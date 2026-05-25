// File: workers/signingJobProcessor.js
//
// Per-job orchestrator yang dipakai `signingJobRunner`.
//
// Tanggung jawab:
//   - Jalankan PDF signing via `pdfSigningThreadPool.run(payload)`.
//   - Jaga lock tetap fresh selama job berjalan via heartbeat ke
//     `signingJobRepository.heartbeat`.
//   - Update progress di milestone tertentu (lihat doc design).
//   - Klasifikasi error → transient (re-queue) atau permanent (mark failed).
//   - Ketika `attemptCount >= maxAttempts`, walaupun error transient,
//     job ditandai `failed` (dead letter).
//   - Tulis `resultJson` final saat sukses.
//
// Phase 4 nanti akan memperluas success path agar:
//   - membuat DocumentVersion baru,
//   - update Document/Package status,
//   - dst.
//
// Phase 3 ini cukup memvalidasi pipeline claim → run → finalize-job-row.
// DB side-effects domain (Document/Package) akan dikerjakan oleh service
// bisnis di Phase 4 saat enqueue dan finalize job.

import logger from "../utils/logger.js";
import { mapWorkerError } from "../errors/workerErrorMapper.js";

const PROGRESS_CLAIMED = 5;

/**
 * Personal/group progress milestones (estimasi). Pool worker memberi
 * sinyal granular tidak tersedia langsung, jadi kita memberi update
 * lebih kasar di luar thread:
 *   - claimed:   5
 *   - signing:   30 (sebelum pool.run)
 *   - completed: 100 (setelah resultJson terisi).
 *
 * Pool/thread sendiri tidak menulis progress karena tidak punya akses
 * ke repository. Bila kelak butuh per-stage progress, thread bisa
 * mem-broadcast event progress yang processor relay ke DB.
 */
const PROGRESS_BEFORE_RUN = 30;

export class SigningJobProcessor {
  /**
   * @param {object} deps
   * @param {object} deps.signingJobRepository
   * @param {object} deps.pdfSigningThreadPool
   * @param {string} deps.workerId
   * @param {object} [deps.config]
   * @param {number} [deps.config.heartbeatIntervalMs]
   */
  constructor({ signingJobRepository, pdfSigningThreadPool, workerId, config = {} }) {
    if (!signingJobRepository) {
      throw new Error("SigningJobProcessor: signingJobRepository wajib disediakan.");
    }
    if (!pdfSigningThreadPool) {
      throw new Error("SigningJobProcessor: pdfSigningThreadPool wajib disediakan.");
    }
    if (!workerId) {
      throw new Error("SigningJobProcessor: workerId wajib disediakan.");
    }
    this.repo = signingJobRepository;
    this.pool = pdfSigningThreadPool;
    this.workerId = workerId;
    this.heartbeatIntervalMs = Math.max(
      5_000,
      Number(config.heartbeatIntervalMs) ||
        Number(process.env.SIGNING_JOB_HEARTBEAT_INTERVAL_MS) ||
        30_000,
    );
  }

  /**
   * Process satu job yang sudah diclaim oleh runner.
   *
   * Job dipastikan masih `processing` dan locked_by = workerId. Method
   * ini akan menulis kembali status terminal via repository.
   *
   * @param {object} job - Job yang sudah diclaim (lihat PrismaSigningJobRepository._mapRawRow).
   */
  async process(job) {
    const startedAt = Date.now();
    let heartbeatTimer = null;

    const stopHeartbeat = () => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    try {
      // 1. Mulai heartbeat. Kalau ada error refresh, log saja —
      //    pekerjaan utama tetap lanjut karena lock_timeout > heartbeat
      //    interval beberapa kali lipat (lihat env design).
      heartbeatTimer = setInterval(async () => {
        try {
          const ok = await this.repo.heartbeat({ jobId: job.id, workerId: this.workerId });
          if (!ok) {
            logger.warn(
              `[SigningJobProcessor] heartbeat hilang (job mungkin di-reclaim) jobId=${job.id} workerId=${this.workerId}`,
            );
          }
        } catch (err) {
          logger.warn(
            `[SigningJobProcessor] heartbeat gagal jobId=${job.id}: ${err.message}`,
          );
        }
      }, this.heartbeatIntervalMs);

      // 2. Progress kasar.
      await this._safeUpdateProgress(job.id, PROGRESS_CLAIMED);
      await this._safeUpdateProgress(job.id, PROGRESS_BEFORE_RUN);

      // 3. Validasi payload — Phase 3 hanya support type "personal" untuk
      //    end-to-end PDF signing. Type lain akan diisi handler-nya di
      //    Phase 4 saat use case bisnis di-rewire ke job.
      const payload = job.payloadJson || {};
      let workerResult;

      try {
        workerResult = await this.pool.run(
          {
            documentVersionId: payload.documentVersionId,
            signaturesToEmbed: payload.signatures || payload.signaturesToEmbed || [],
            options: payload.options || {},
          },
          { jobId: job.id },
        );
      } catch (err) {
        // Job-level error: classify, decide transient vs permanent.
        const mapped = mapWorkerError(err);
        const attempt = (job.attemptCount || 0); // attemptCount sudah di-increment saat claim
        const reachedMax = attempt >= (job.maxAttempts || 3);

        logger.error(
          `[SigningJobProcessor] job error jobId=${job.id} type=${job.type} code=${mapped.errorCode} transient=${mapped.transient} attempt=${attempt}/${job.maxAttempts}`,
        );

        if (mapped.transient && !reachedMax) {
          // Transient → balik ke queued; job akan diclaim ulang.
          await this.repo.requeueTransient({
            jobId: job.id,
            workerId: this.workerId,
            errorCode: mapped.errorCode,
            errorMessage: mapped.errorMessage,
          });
          return { outcome: "requeued", errorCode: mapped.errorCode };
        }

        // Permanent atau attempt habis → mark failed.
        await this.repo.markFailed({
          jobId: job.id,
          workerId: this.workerId,
          errorCode: mapped.errorCode,
          errorMessage: mapped.errorMessage,
          resultJson: this._buildFailureSummary(payload, mapped),
        });
        return { outcome: "failed", errorCode: mapped.errorCode };
      }

      // 4. Sukses. Tulis resultJson sesuai tipe job (Phase 3 baru menyimpan
      //    output worker apa adanya; Phase 4 akan memperluas dengan
      //    versionId baru, packageId update, dll setelah DB transaction).
      const resultJson = this._buildSuccessResult(job, workerResult);

      await this.repo.markCompleted({
        jobId: job.id,
        workerId: this.workerId,
        resultJson,
      });

      logger.info(
        `[SigningJobProcessor] job completed jobId=${job.id} type=${job.type} durationMs=${Date.now() - startedAt}`,
      );
      return { outcome: "completed" };
    } finally {
      stopHeartbeat();
    }
  }

  // ─── Internal helpers ────────────────────────────────────────────

  async _safeUpdateProgress(jobId, progress) {
    try {
      await this.repo.updateProgress({
        jobId,
        workerId: this.workerId,
        progress,
      });
    } catch (err) {
      logger.warn(
        `[SigningJobProcessor] gagal update progress jobId=${jobId}: ${err.message}`,
      );
    }
  }

  _buildSuccessResult(job, workerResult) {
    const payload = job.payloadJson || {};
    const base = {
      publicUrl: workerResult.publicUrl,
      accessCode: workerResult.accessCode || null,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
    };

    if (job.type === "personal" || job.type === "group_finalize") {
      return {
        ...base,
        documentId: job.documentId || null,
        documentVersionId: payload.documentVersionId || null,
      };
    }

    if (job.type === "package") {
      return {
        ...base,
        packageId: job.packageId || null,
      };
    }

    return base;
  }

  _buildFailureSummary(payload, mapped) {
    return {
      errorCode: mapped.errorCode,
      errorMessage: mapped.errorMessage,
      transient: mapped.transient,
      payloadSummary: {
        documentVersionId: payload.documentVersionId || null,
        signatureCount: Array.isArray(payload.signatures) ? payload.signatures.length : 0,
      },
    };
  }
}

export default SigningJobProcessor;
