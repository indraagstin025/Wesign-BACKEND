/**
 * @file pdfSigningThreadPool.test.js
 * @description Integration test untuk `PdfSigningThreadPool` (Phase 6c).
 *
 * Tidak memakai worker PDF asli — pool diinstantiasi dengan fake worker
 * script yang menyimulasikan perilaku ready/result/error/timeout/crash.
 *
 * Cakupan:
 * - run() sukses → resolve dengan result
 * - run() error → reject dengan err.code dari pesan
 * - run() job timeout → reject WORKER_TIMEOUT (transient)
 * - run() crash exit → reject WORKER_CRASH (transient)
 * - shutdown() → reject pending tasks dan terminate semua handle
 * - run() saat shutting down → langsung reject POOL_SHUTTING_DOWN
 * - poolSize: queue dipertahankan saat semua handle busy
 */

import { resolve } from "path";
import { writeFileSync, mkdirSync, rmSync, existsSync } from "fs";

import { PdfSigningThreadPool } from "../../src/workers/pdfSigningThreadPool.js";

// Pakai cwd-relative path supaya kompatibel dengan babel preset-env yang
// compile ESM → CJS (kehilangan import.meta).
const TMP_DIR = resolve(process.cwd(), "__test__/workers/.tmp-fake-workers");

beforeAll(() => {
  if (!existsSync(TMP_DIR)) mkdirSync(TMP_DIR, { recursive: true });
});
afterAll(() => {
  if (existsSync(TMP_DIR)) {
    try { rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

/**
 * Tulis fake worker script ke disk dan kembalikan path absolutnya.
 * Script di-write per test supaya isolasi.
 */
const writeFakeWorker = (name, source) => {
  const path = resolve(TMP_DIR, `${name}.mjs`);
  writeFileSync(path, source, "utf8");
  return path;
};

// ──────────────────────────────────────────────────────────────────────

describe("PdfSigningThreadPool — happy path", () => {
  it("run() sukses → resolve dengan result", async () => {
    const path = writeFakeWorker(
      "happy",
      `
      import { parentPort } from "worker_threads";
      parentPort.postMessage({ type: "ready" });
      parentPort.on("message", (msg) => {
        if (msg.type === "shutdown") { process.exit(0); }
        if (msg.type === "run") {
          parentPort.postMessage({
            type: "result",
            jobId: msg.jobId,
            result: { publicUrl: "ok", jobId: msg.jobId },
          });
        }
      });
      `,
    );

    const pool = new PdfSigningThreadPool({
      poolSize: 1,
      jobTimeoutMs: 5000,
      idleTimeoutMs: 60_000,
      workerScript: path,
    });
    try {
      const out = await pool.run({ foo: 1 }, { jobId: "j-1" });
      expect(out).toEqual({ publicUrl: "ok", jobId: "j-1" });
    } finally {
      await pool.shutdown();
    }
  }, 15_000);

  it("queue saat semua handle busy → eksekusi setelah handle bebas", async () => {
    const path = writeFakeWorker(
      "queue",
      `
      import { parentPort } from "worker_threads";
      parentPort.postMessage({ type: "ready" });
      parentPort.on("message", (msg) => {
        if (msg.type === "shutdown") { process.exit(0); }
        if (msg.type === "run") {
          // Delay 300ms supaya pesan kedua benar-benar antri.
          setTimeout(() => {
            parentPort.postMessage({
              type: "result",
              jobId: msg.jobId,
              result: { jobId: msg.jobId },
            });
          }, 300);
        }
      });
      `,
    );

    const pool = new PdfSigningThreadPool({
      poolSize: 1,
      jobTimeoutMs: 5000,
      idleTimeoutMs: 60_000,
      workerScript: path,
    });
    try {
      const r1 = pool.run({}, { jobId: "j-1" });
      const r2 = pool.run({}, { jobId: "j-2" });
      const out = await Promise.all([r1, r2]);
      expect(out[0]).toEqual({ jobId: "j-1" });
      expect(out[1]).toEqual({ jobId: "j-2" });
    } finally {
      await pool.shutdown();
    }
  }, 15_000);
});

// ──────────────────────────────────────────────────────────────────────

describe("PdfSigningThreadPool — error & timeout & crash", () => {
  it("worker postMessage error → reject dengan err.code dari payload", async () => {
    const path = writeFakeWorker(
      "errjob",
      `
      import { parentPort } from "worker_threads";
      parentPort.postMessage({ type: "ready" });
      parentPort.on("message", (msg) => {
        if (msg.type === "shutdown") { process.exit(0); }
        if (msg.type === "run") {
          parentPort.postMessage({
            type: "error",
            jobId: msg.jobId,
            error: {
              name: "Error",
              message: "PDF is encrypted",
              code: "ENCRYPTED_FILE_NOT_ALLOWED",
              statusCode: 400,
            },
          });
        }
      });
      `,
    );

    const pool = new PdfSigningThreadPool({
      poolSize: 1,
      jobTimeoutMs: 5000,
      idleTimeoutMs: 60_000,
      workerScript: path,
    });
    try {
      let caught;
      try {
        await pool.run({}, { jobId: "j-err" });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeDefined();
      expect(caught.code).toBe("ENCRYPTED_FILE_NOT_ALLOWED");
      expect(caught.message).toMatch(/PDF is encrypted/);
    } finally {
      await pool.shutdown();
    }
  }, 15_000);

  it("worker tidak balas dalam jobTimeoutMs → reject WORKER_TIMEOUT (transient)", async () => {
    const path = writeFakeWorker(
      "stuck",
      `
      import { parentPort } from "worker_threads";
      parentPort.postMessage({ type: "ready" });
      parentPort.on("message", (msg) => {
        if (msg.type === "shutdown") { process.exit(0); }
        // Run message: SENGAJA tidak balas — biarkan pool timeout.
      });
      `,
    );

    const pool = new PdfSigningThreadPool({
      poolSize: 1,
      jobTimeoutMs: 600,
      idleTimeoutMs: 60_000,
      workerScript: path,
    });
    try {
      let caught;
      try {
        await pool.run({}, { jobId: "j-stuck" });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeDefined();
      expect(caught.code).toBe("WORKER_TIMEOUT");
      expect(caught.transient).toBe(true);
    } finally {
      await pool.shutdown();
    }
  }, 15_000);

  it("worker process.exit(1) saat job aktif → reject WORKER_CRASH (transient)", async () => {
    const path = writeFakeWorker(
      "crash",
      `
      import { parentPort } from "worker_threads";
      parentPort.postMessage({ type: "ready" });
      parentPort.on("message", (msg) => {
        if (msg.type === "shutdown") { process.exit(0); }
        if (msg.type === "run") {
          // Crash hard sebelum kirim result.
          setTimeout(() => process.exit(1), 50);
        }
      });
      `,
    );

    const pool = new PdfSigningThreadPool({
      poolSize: 1,
      jobTimeoutMs: 5000,
      idleTimeoutMs: 60_000,
      workerScript: path,
    });
    try {
      let caught;
      try {
        await pool.run({}, { jobId: "j-crash" });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeDefined();
      expect(caught.code).toBe("WORKER_CRASH");
      expect(caught.transient).toBe(true);
    } finally {
      await pool.shutdown();
    }
  }, 15_000);
});

// ──────────────────────────────────────────────────────────────────────

describe("PdfSigningThreadPool — shutdown", () => {
  it("run() setelah shutdown → POOL_SHUTTING_DOWN", async () => {
    const path = writeFakeWorker(
      "noop",
      `
      import { parentPort } from "worker_threads";
      parentPort.postMessage({ type: "ready" });
      parentPort.on("message", (msg) => {
        if (msg.type === "shutdown") { process.exit(0); }
      });
      `,
    );
    const pool = new PdfSigningThreadPool({
      poolSize: 1,
      jobTimeoutMs: 5000,
      idleTimeoutMs: 60_000,
      workerScript: path,
    });
    await pool.shutdown();
    let caught;
    try {
      await pool.run({}, { jobId: "j-late" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    expect(caught.code).toBe("POOL_SHUTTING_DOWN");
  }, 15_000);

  it("shutdown saat ada queued task → reject POOL_SHUTTING_DOWN untuk task antrian", async () => {
    // Worker yang nge-stuck supaya task pertama tidak selesai dan task
    // kedua tetap di queue saat shutdown.
    const path = writeFakeWorker(
      "stuck-busy",
      `
      import { parentPort } from "worker_threads";
      parentPort.postMessage({ type: "ready" });
      parentPort.on("message", (msg) => {
        if (msg.type === "shutdown") { process.exit(0); }
        // Tidak balas pesan run — handle stay busy.
      });
      `,
    );
    const pool = new PdfSigningThreadPool({
      poolSize: 1,
      jobTimeoutMs: 60_000,
      idleTimeoutMs: 60_000,
      workerScript: path,
    });

    // Task pertama akan jalan (handle 1 busy stuck).
    const first = pool.run({}, { jobId: "j-running" }).catch((e) => e);
    // Beri sedikit waktu agar handle pertama benar-benar busy & queue
    // berikutnya tidak di-dispatch.
    await new Promise((r) => setTimeout(r, 100));
    // Task kedua antri di queue (poolSize=1).
    const second = pool.run({}, { jobId: "j-queued" }).catch((e) => e);

    await pool.shutdown();
    const out = await Promise.all([first, second]);
    // Task pertama (busy) di-cleanup oleh terminate handle.
    expect(out[0]).toBeInstanceOf(Error);
    // Task kedua di-reject langsung saat shutdown drain queue.
    expect(out[1]).toBeInstanceOf(Error);
    expect(out[1].code).toBe("POOL_SHUTTING_DOWN");
  }, 15_000);
});
