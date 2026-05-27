// File: workers/pdfSigningThreadPool.js

import { Worker } from "worker_threads";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { EventEmitter } from "events";
import logger from "../utils/logger.js";

// Resolve module directory dengan kompatibilitas ganda:
// - Production: file dijalankan sebagai ESM (`"type": "module"`).
//   `import.meta.url` tersedia, ambil via `eval` supaya Babel tidak
//   mencoba parse di build CJS untuk Jest.
// - Test (Jest + babel-preset-env target current node): file di-compile
//   ke CJS, `__dirname` sudah disediakan Node sebagai variabel global.
//   Cabang `eval` tidak akan tereksekusi karena `__dirname !== undefined`.
const __moduleDirname = (() => {
  if (typeof __dirname !== "undefined") return __dirname;
  // eslint-disable-next-line no-eval
  return dirname(fileURLToPath(eval("import.meta.url")));
})();

const DEFAULT_POOL_SIZE = Number(process.env.PDF_SIGNING_THREAD_POOL_SIZE || 1);
const DEFAULT_IDLE_TIMEOUT_MS = Number(process.env.PDF_SIGNING_THREAD_IDLE_TIMEOUT_MS || 10_000);
const DEFAULT_JOB_TIMEOUT_MS = Number(process.env.PDF_SIGNING_THREAD_JOB_TIMEOUT_MS || 120_000);

/**
 * @file pdfSigningThreadPool.js
 *
 * @description Pool worker thread untuk menjalankan PDF signing core.
 *
 * Behavior penting:
 * - `run(payload, { jobId })` mengambil thread idle (atau spawn baru sampai
 *   `poolSize`), kirim job, tunggu hasil. Saat job selesai/gagal, thread
 *   dikembalikan ke pool.
 * - Idle terminate: thread idle yang tidak dipakai selama
 *   `idleTimeoutMs` di-terminate untuk lepas memory pdf-lib/@signpdf yang
 *   masih dipegang dependency-nya.
 * - Job timeout: kalau worker tidak mengirim balasan dalam `jobTimeoutMs`,
 *   thread dihentikan paksa dan promise direject dengan error code
 *   `WORKER_TIMEOUT` (transient).
 * - Crash handling: kalau worker exit dengan code != 0 saat job aktif,
 *   reject dengan code `WORKER_CRASH` (transient).
 *
 * Pemakaian (akan dipakai di Phase 3 oleh signingJobProcessor):
 *
 *   const pool = new PdfSigningThreadPool();
 *   const result = await pool.run(payload, { jobId });
 *   await pool.shutdown(); // saat worker service stop
 */

const STATE_IDLE = "idle";
const STATE_BUSY = "busy";
const STATE_TERMINATED = "terminated";

class WorkerHandle {
  /**
   * @param {Worker} worker
   * @param {object} opts
   */
  constructor(worker, opts) {
    this.worker = worker;
    this.opts = opts;
    this.state = STATE_IDLE;
    this.threadId = worker.threadId;
    this.currentJobId = null;
    this.currentReject = null;
    this.currentResolve = null;
    this.jobTimeoutHandle = null;
    this.idleTimeoutHandle = null;
  }

  clearJobTimeout() {
    if (this.jobTimeoutHandle) {
      clearTimeout(this.jobTimeoutHandle);
      this.jobTimeoutHandle = null;
    }
  }

  clearIdleTimeout() {
    if (this.idleTimeoutHandle) {
      clearTimeout(this.idleTimeoutHandle);
      this.idleTimeoutHandle = null;
    }
  }
}

export class PdfSigningThreadPool extends EventEmitter {
  /**
   * @param {object} [options]
   * @param {number} [options.poolSize]          - Default dari env, fallback 1.
   * @param {number} [options.idleTimeoutMs]     - Default 10s.
   * @param {number} [options.jobTimeoutMs]      - Default 120s.
   * @param {string} [options.workerScript]      - Path absolut ke worker script. Default `pdfSigningThread.js` di folder yang sama.
   */
  constructor({
    poolSize = DEFAULT_POOL_SIZE,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
    jobTimeoutMs = DEFAULT_JOB_TIMEOUT_MS,
    workerScript = resolve(__moduleDirname, "pdfSigningThread.js"),
  } = {}) {
    super();
    this.poolSize = Math.max(1, Number(poolSize) || 1);
    this.idleTimeoutMs = Math.max(1000, Number(idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS);
    this.jobTimeoutMs = Math.max(1000, Number(jobTimeoutMs) || DEFAULT_JOB_TIMEOUT_MS);
    this.workerScript = workerScript;

    /** @type {WorkerHandle[]} */
    this.handles = [];
    /** @type {Array<{payload:object, jobId:string, resolve:Function, reject:Function}>} */
    this.queue = [];
    this.shuttingDown = false;
  }

  /**
   * Run a job in a worker thread. Returns the worker result.
   *
   * @param {object} payload     - PDF signing payload (lihat pdfSigningCore).
   * @param {object} [meta]
   * @param {string} [meta.jobId]
   */
  run(payload, { jobId = null } = {}) {
    if (this.shuttingDown) {
      const err = new Error("Thread pool sedang shutdown.");
      err.code = "POOL_SHUTTING_DOWN";
      return Promise.reject(err);
    }

    return new Promise((resolveJob, rejectJob) => {
      const task = { payload, jobId, resolve: resolveJob, reject: rejectJob };
      this.queue.push(task);
      this._dispatchNext();
    });
  }

  /**
   * Stop the pool and terminate all workers. Pending tasks are rejected.
   * @returns {Promise<void>}
   */
  async shutdown() {
    this.shuttingDown = true;
    while (this.queue.length) {
      const task = this.queue.shift();
      const err = new Error("Thread pool sedang shutdown sebelum job dijalankan.");
      err.code = "POOL_SHUTTING_DOWN";
      task.reject(err);
    }
    const handles = this.handles.slice();
    this.handles = [];
    await Promise.all(
      handles.map((h) => {
        h.clearIdleTimeout();
        h.clearJobTimeout();
        return this._terminateHandle(h);
      }),
    );
  }

  // ─── Internal ─────────────────────────────────────────────────────────

  _dispatchNext() {
    if (!this.queue.length) return;

    // Cari handle idle.
    let idle = this.handles.find((h) => h.state === STATE_IDLE);
    if (idle) {
      const task = this.queue.shift();
      this._assignTask(idle, task);
      return;
    }

    // Spawn handle baru kalau di bawah poolSize.
    if (this.handles.length < this.poolSize) {
      const handle = this._spawnWorker();
      this.handles.push(handle);
      // Setelah worker ready, _dispatchNext dipanggil ulang.
      // Catatan: assignment dilakukan saat `ready` event diterima di _spawnWorker.
      return;
    }

    // Semua busy + pool penuh — task tetap di queue, akan dipick saat ada handle free.
  }

  _spawnWorker() {
    const worker = new Worker(this.workerScript);
    const handle = new WorkerHandle(worker, {
      idleTimeoutMs: this.idleTimeoutMs,
      jobTimeoutMs: this.jobTimeoutMs,
    });

    worker.on("message", (msg) => this._onWorkerMessage(handle, msg));
    worker.on("error", (err) => this._onWorkerError(handle, err));
    worker.on("exit", (code) => this._onWorkerExit(handle, code));

    return handle;
  }

  _assignTask(handle, task) {
    handle.clearIdleTimeout();
    handle.state = STATE_BUSY;
    handle.currentJobId = task.jobId;
    handle.currentResolve = task.resolve;
    handle.currentReject = task.reject;

    // Job timeout safety.
    handle.jobTimeoutHandle = setTimeout(() => {
      logger.warn(
        `[pdfSigningThreadPool] Job timeout — terminating thread. threadId=${handle.threadId} jobId=${task.jobId}`,
      );
      const reject = handle.currentReject;
      this._cleanupHandleSlot(handle);
      // Terminate thread (tidak ditunggu sebelum reject).
      this._terminateHandle(handle, { failJob: false }).catch(() => {});
      const err = new Error("Worker thread timeout saat memproses signing.");
      err.code = "WORKER_TIMEOUT";
      err.transient = true;
      if (reject) reject(err);
    }, this.jobTimeoutMs);

    handle.worker.postMessage({ type: "run", jobId: task.jobId, payload: task.payload });
  }

  _onWorkerMessage(handle, msg) {
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "ready") {
      // Spawn selesai → coba dispatch task pertama.
      this._dispatchNext();
      return;
    }

    if (msg.type === "result") {
      const resolve = handle.currentResolve;
      this._completeHandle(handle, "result");
      if (resolve) resolve(msg.result);
      this._dispatchNext();
      return;
    }

    if (msg.type === "error") {
      const reject = handle.currentReject;
      this._completeHandle(handle, "error");
      const err = new Error(msg.error?.message || "Worker thread error.");
      err.name = msg.error?.name || "Error";
      err.code = msg.error?.code || null;
      err.statusCode = msg.error?.statusCode || null;
      if (reject) reject(err);
      this._dispatchNext();
    }
  }

  _onWorkerError(handle, err) {
    logger.error(
      `[pdfSigningThreadPool] worker error threadId=${handle.threadId}: ${err?.message || err}`,
    );
    if (handle.state === STATE_BUSY) {
      const reject = handle.currentReject;
      this._cleanupHandleSlot(handle);
      const wrap = new Error(`Worker thread crashed: ${err?.message || "unknown"}`);
      wrap.code = "WORKER_CRASH";
      wrap.transient = true;
      if (reject) reject(wrap);
    }
    handle.state = STATE_TERMINATED;
    this._removeHandle(handle);
    this._dispatchNext();
  }

  _onWorkerExit(handle, code) {
    if (handle.state === STATE_BUSY) {
      // Thread mati saat job aktif — reject dengan transient WORKER_CRASH.
      const reject = handle.currentReject;
      this._cleanupHandleSlot(handle);
      const err = new Error(`Worker thread keluar dengan code ${code}.`);
      err.code = "WORKER_CRASH";
      err.transient = true;
      if (reject) reject(err);
    }
    handle.state = STATE_TERMINATED;
    handle.clearIdleTimeout();
    handle.clearJobTimeout();
    this._removeHandle(handle);
    if (!this.shuttingDown) this._dispatchNext();
  }

  _completeHandle(handle, _outcome) {
    handle.clearJobTimeout();
    handle.currentJobId = null;
    handle.currentResolve = null;
    handle.currentReject = null;
    handle.state = STATE_IDLE;

    // Idle terminate: kalau tidak ada job lain, jadwalkan terminate untuk lepas memory.
    handle.clearIdleTimeout();
    handle.idleTimeoutHandle = setTimeout(() => {
      if (handle.state !== STATE_IDLE) return;
      logger.info(
        `[pdfSigningThreadPool] Idle timeout — terminating thread. threadId=${handle.threadId}`,
      );
      this._terminateHandle(handle).catch(() => {});
    }, this.idleTimeoutMs);
  }

  _cleanupHandleSlot(handle) {
    handle.clearJobTimeout();
    handle.currentJobId = null;
    handle.currentResolve = null;
    handle.currentReject = null;
  }

  async _terminateHandle(handle, { failJob = true } = {}) {
    try {
      handle.state = STATE_TERMINATED;
      handle.clearIdleTimeout();
      handle.clearJobTimeout();

      if (failJob && handle.currentReject) {
        const reject = handle.currentReject;
        handle.currentReject = null;
        handle.currentResolve = null;
        const err = new Error("Worker thread di-terminate sebelum job selesai.");
        err.code = "WORKER_CRASH";
        err.transient = true;
        reject(err);
      }

      // Coba shutdown rapi dulu (worker disconnect Prisma client). Beri
      // timeout pendek; bila worker tidak exit, fallback ke terminate().
      const gracefulExit = new Promise((resolve) => {
        const onExit = () => {
          handle.worker.off("exit", onExit);
          resolve();
        };
        handle.worker.on("exit", onExit);
        try {
          handle.worker.postMessage({ type: "shutdown" });
        } catch {
          handle.worker.off("exit", onExit);
          resolve();
        }
      });
      const timeout = new Promise((resolve) => setTimeout(resolve, 1500));
      await Promise.race([gracefulExit, timeout]);

      // Force terminate kalau belum exit (Promise.race sudah resolve).
      await handle.worker.terminate().catch(() => {});
    } finally {
      this._removeHandle(handle);
    }
  }

  _removeHandle(handle) {
    const idx = this.handles.indexOf(handle);
    if (idx >= 0) this.handles.splice(idx, 1);
  }
}

export default PdfSigningThreadPool;
