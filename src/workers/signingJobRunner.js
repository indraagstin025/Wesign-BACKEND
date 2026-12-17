// File: workers/signingJobRunner.js
//
// Entry point untuk worker service signing.
// Dijalankan via:  npm run worker:signing
//
// Tugas:
//   1. Inisialisasi Prisma + repository + thread pool + processor.
//   2. Loop polling claim job dengan interval `SIGNING_JOB_POLL_INTERVAL_MS`.
//   3. Konkurensi dibatasi `PDF_SIGNING_THREAD_POOL_SIZE` agar 1 worker
//      thread per job (sesuai design).
//   4. Graceful shutdown (SIGTERM/SIGINT): hentikan polling baru, drain
//      job aktif sampai `SIGNING_WORKER_SHUTDOWN_GRACE_MS`, lalu exit.
//      Job yang belum selesai akan di-reclaim oleh worker lain setelah
//      lock timeout.

import "dotenv/config";
import os from "os";
import crypto from "crypto";
import { PrismaClient } from "@prisma/client";

import logger from "../utils/logger.js";
import { initCache, closeCache } from "../lib/cache.js";
import { applySoftDeleteExtension } from "../infrastructure/prisma/softDeleteMiddleware.js";
import { PrismaSigningJobRepository } from "../repository/prisma/PrismaSigningJobRepository.js";
import { PrismaVersionRepository } from "../repository/prisma/PrismaVersionRepository.js";
import { PrismaDocumentRepository } from "../repository/prisma/PrismaDocumentRepository.js";
import { PrismaSignatureRepository } from "../repository/prisma/PrismaSignatureRepository.js";
import { PrismaGroupSignatureRepository } from "../repository/prisma/PrismaGroupSignatureRepository.js";
import { PrismaPackageRepository } from "../repository/prisma/PrismaPackageRepository.js";
import { PrismaGroupDocumentWorkflowRepository } from "../repository/prisma/PrismaGroupDocumentWorkflowRepository.js";
import { PdfSigningThreadPool } from "./pdfSigningThreadPool.js";
import { SigningJobProcessor } from "./signingJobProcessor.js";
import { SigningOutcomeHandlers } from "./signingOutcomeHandlers.js";
import AuditService from "../infrastructure/audit/AuditService.js";
import { PrismaAuditLogRepository } from "../repository/prisma/PrismaAuditLogRepository.js";

function resolveWorkerId() {
  const fromEnv = process.env.SIGNING_WORKER_ID && process.env.SIGNING_WORKER_ID.trim();
  if (fromEnv) return fromEnv;
  const host = os.hostname() || "host";
  const rand = crypto.randomBytes(3).toString("hex");
  return `${host}-${process.pid}-${rand}`;
}

const POLL_INTERVAL_MS = Math.max(
  100,
  Number(process.env.SIGNING_JOB_POLL_INTERVAL_MS) || 1000,
);
const LOCK_TIMEOUT_MS = Math.max(
  10_000,
  Number(process.env.SIGNING_JOB_LOCK_TIMEOUT_MS) || 300_000,
);
const POOL_SIZE = Math.max(1, Number(process.env.PDF_SIGNING_THREAD_POOL_SIZE) || 1);
const SHUTDOWN_GRACE_MS = Math.max(
  1_000,
  Number(process.env.SIGNING_WORKER_SHUTDOWN_GRACE_MS) || 30_000,
);

class SigningJobRunner {
  constructor() {
    this.workerId = resolveWorkerId();
    this.basePrisma = new PrismaClient();
    this.prisma = applySoftDeleteExtension(this.basePrisma);
    this.repo = new PrismaSigningJobRepository(this.prisma);

    // Repository tambahan untuk outcome handlers (DB side-effect setelah
    // PDF signing sukses): create DocumentVersion baru, update Document, dll.
    this.versionRepository = new PrismaVersionRepository(this.prisma);
    this.documentRepository = new PrismaDocumentRepository(this.prisma);
    this.signatureRepository = new PrismaSignatureRepository(this.prisma);
    this.groupSignatureRepository = new PrismaGroupSignatureRepository(this.prisma);
    this.packageRepository = new PrismaPackageRepository(this.prisma);
    this.groupDocumentWorkflowRepository = new PrismaGroupDocumentWorkflowRepository(this.prisma);
    this.auditRepository = new PrismaAuditLogRepository(this.prisma);
    this.auditService = new AuditService(this.auditRepository);

    this.outcomeHandlers = new SigningOutcomeHandlers({
      versionRepository: this.versionRepository,
      documentRepository: this.documentRepository,
      signatureRepository: this.signatureRepository,
      groupSignatureRepository: this.groupSignatureRepository,
      groupDocumentWorkflowRepository: this.groupDocumentWorkflowRepository,
      packageRepository: this.packageRepository,
      auditService: this.auditService,
    });

    this.pool = new PdfSigningThreadPool({ poolSize: POOL_SIZE });
    this.processor = new SigningJobProcessor({
      signingJobRepository: this.repo,
      pdfSigningThreadPool: this.pool,
      workerId: this.workerId,
      outcomeHandlers: this.outcomeHandlers,
      versionRepository: this.versionRepository,
    });

    this.activeCount = 0;
    this.running = false;
    this.shuttingDown = false;
    this.tickTimer = null;
  }

  async start() {
    await initCache().catch((err) => {
      logger.warn(`[signingJobRunner] cache init gagal: ${err.message}`);
    });
    this.running = true;
    logger.info(
      `[signingJobRunner] start workerId=${this.workerId} poolSize=${POOL_SIZE} poll=${POLL_INTERVAL_MS}ms lockTimeout=${LOCK_TIMEOUT_MS}ms`,
    );
    this._scheduleNextTick(0);
  }

  async shutdown(reason = "manual") {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.running = false;

    logger.info(
      `[signingJobRunner] shutdown begin reason=${reason} active=${this.activeCount}`,
    );

    if (this.tickTimer) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }

    // Drain in-flight jobs sampai grace period habis.
    const deadline = Date.now() + SHUTDOWN_GRACE_MS;
    while (this.activeCount > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }

    if (this.activeCount > 0) {
      logger.warn(
        `[signingJobRunner] shutdown grace habis dengan ${this.activeCount} job aktif. Lock akan di-reclaim worker lain setelah ${LOCK_TIMEOUT_MS}ms.`,
      );
    }

    try {
      await this.pool.shutdown();
    } catch (err) {
      logger.warn(`[signingJobRunner] pool shutdown error: ${err.message}`);
    }

    try {
      await closeCache();
    } catch (err) {
      logger.warn(`[signingJobRunner] cache close error: ${err.message}`);
    }

    try {
      await this.basePrisma.$disconnect();
    } catch (err) {
      logger.warn(`[signingJobRunner] prisma disconnect error: ${err.message}`);
    }

    logger.info("[signingJobRunner] shutdown complete");
  }

  // ─── Internal ─────────────────────────────────────────────────────

  _scheduleNextTick(delayMs = POLL_INTERVAL_MS) {
    if (!this.running) return;
    this.tickTimer = setTimeout(() => this._tick().catch((err) => {
      logger.error(`[signingJobRunner] tick error: ${err.message}`);
    }), delayMs);
  }

  async _tick() {
    if (!this.running) return;

    // Kapasitas saat ini: pool size dikurangi job aktif.
    while (this.running && this.activeCount < POOL_SIZE) {
      let job = null;
      try {
        job = await this.repo.claimNext({
          workerId: this.workerId,
          lockTimeoutMs: LOCK_TIMEOUT_MS,
        });
      } catch (err) {
        logger.error(`[signingJobRunner] claimNext error: ${err.message}`);
        break;
      }
      if (!job) break;

      this.activeCount++;
      logger.info(
        `[signingJobRunner] claimed jobId=${job.id} type=${job.type} attempt=${job.attemptCount}/${job.maxAttempts}`,
      );

      // Fire-and-forget — multiple jobs run in parallel up to poolSize.
      this._runJob(job).catch((err) => {
        logger.error(
          `[signingJobRunner] unhandled error in processor jobId=${job.id}: ${err.message}`,
        );
      }).finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
      });
    }

    this._scheduleNextTick();
  }

  async _runJob(job) {
    try {
      await this.processor.process(job);
    } catch (err) {
      // Processor sudah klasifikasi outcome (completed/requeued/failed)
      // termasuk untuk error post-run-persistence. Sampai sini berarti
      // ada bug atau error tak terduga di luar happy-path. Log agar
      // terlihat; lock akan timeout dan worker lain akan reclaim.
      logger.error(
        `[signingJobRunner] processor.process unexpected throw jobId=${job.id}: ${err.message}`,
      );
    }
  }
}

// ─── Entry ─────────────────────────────────────────────────────────────

const runner = new SigningJobRunner();

const handleSignal = async (signal) => {
  await runner.shutdown(signal);
  process.exit(0);
};
process.on("SIGTERM", () => handleSignal("SIGTERM"));
process.on("SIGINT", () => handleSignal("SIGINT"));

process.on("unhandledRejection", (reason) => {
  logger.error(
    `[signingJobRunner] unhandledRejection: ${reason && reason.message ? reason.message : reason}`,
  );
});
process.on("uncaughtException", (err) => {
  logger.error(`[signingJobRunner] uncaughtException: ${err.message}`);
});

runner.start().catch((err) => {
  logger.error(`[signingJobRunner] gagal start: ${err.message}`);
  process.exit(1);
});

export default runner;
