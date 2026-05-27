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
// Phase 3 ini menyediakan pipeline claim → run → finalize-job-row.
// Worker mengisi storage signed PDF + audit trail dengan deterministic
// key per job (lihat `buildStorageKeys`) sehingga retry idempotent.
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

/**
 * Deterministic storage keys supaya retry overwrite file yang sama dan
 * tidak membuat orphan saat DB commit gagal di akhir flow.
 *
 * Format:
 *   signed-documents/{userId}/jobs/{jobId}/{documentId}.pdf
 *   audit-trails/{userId}/jobs/{jobId}/{documentId}.pdf
 *
 * Untuk job package (multi-dokumen), Phase 4 akan mengganti
 * `documentId` jadi per-item id saat looping di processor.
 *
 * NOTE Phase 4 (enqueue): caller WAJIB mengisi `job.documentId` untuk
 * personal/group_finalize, dan menyertakan documentId per item saat
 * looping package. Saat ini fallback ke `payload.documentVersionId`
 * tetap retry-safe (key konsisten antar retry job yang sama), tetapi
 * tidak persis sesuai format design `{documentId}.pdf` dan menyulitkan
 * cleanup cron yang nanti hendak mencocokkan jobs <-> documents.
 */
function buildStorageKeys({ job, payload }) {
  const userId = job.userId;
  const jobId = job.id;

  const documentId =
    job.documentId ||
    payload?.documentVersionId ||
    "doc";

  return {
    signedPdfKey: `signed-documents/${userId}/jobs/${jobId}/${documentId}.pdf`,
    auditTrailKey: `audit-trails/${userId}/jobs/${jobId}/${documentId}.pdf`,
  };
}

export class SigningJobProcessor {
  /**
   * @param {object} deps
   * @param {object} deps.signingJobRepository
   * @param {object} deps.pdfSigningThreadPool
   * @param {string} deps.workerId
   * @param {object} [deps.outcomeHandlers] - SigningOutcomeHandlers instance.
   *   Bila tidak disediakan, processor akan menyimpan workerResult apa adanya
   *   (back-compat dengan Phase 3 yang belum punya domain outcome).
   * @param {object} [deps.config]
   * @param {number} [deps.config.heartbeatIntervalMs]
   */
  constructor({ signingJobRepository, pdfSigningThreadPool, workerId, outcomeHandlers = null, config = {} }) {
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
    this.outcomeHandlers = outcomeHandlers;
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

      // 3. Eksekusi PDF signing.
      //    - Untuk personal / group_finalize: 1 panggilan pool.run, lalu
      //      outcome handler mencatat side-effect DB.
      //    - Untuk package: outcome handler yang mengatur loop per dokumen
      //      memakai callback runWorker → pool.run sekali per item supaya
      //      thread idle terminate antar dokumen dan memory tidak akumulasi.
      const payload = job.payloadJson || {};
      const isPackage = job.type === "package";
      const storageKeys = isPackage ? null : buildStorageKeys({ job, payload });

      let workerResult = null;
      if (!isPackage) {
        try {
          workerResult = await this.pool.run(
            {
              documentVersionId: payload.documentVersionId,
              signaturesToEmbed: payload.signatures || payload.signaturesToEmbed || [],
              options: payload.options || {},
              storageKeys,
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
            const requeued = await this.repo.requeueTransient({
              jobId: job.id,
              workerId: this.workerId,
              errorCode: mapped.errorCode,
              errorMessage: mapped.errorMessage,
            });
            if (!requeued) {
              logger.warn(
                `[SigningJobProcessor] requeueTransient lost lock jobId=${job.id} workerId=${this.workerId}`,
              );
              return { outcome: "lost_lock", errorCode: mapped.errorCode };
            }
            return { outcome: "requeued", errorCode: mapped.errorCode };
          }

          // Permanent atau attempt habis → mark failed.
          const failed = await this.repo.markFailed({
            jobId: job.id,
            workerId: this.workerId,
            errorCode: mapped.errorCode,
            errorMessage: mapped.errorMessage,
            resultJson: this._buildFailureSummary(payload, mapped),
          });
          if (!failed) {
            logger.warn(
              `[SigningJobProcessor] markFailed lost lock jobId=${job.id} workerId=${this.workerId}`,
            );
            return { outcome: "lost_lock", errorCode: mapped.errorCode };
          }
          return { outcome: "failed", errorCode: mapped.errorCode };
        }
      }

      // 4. Sukses signing. Jalankan outcome handler (DB side-effect:
      //    DocumentVersion baru, update Document/Package, dll) lalu
      //    tandai completed.
      //
      //    Worker sudah upload signed PDF + audit trail dengan deterministic
      //    storage key, jadi kalau outcome/markCompleted gagal (DB transient),
      //    kita aman untuk requeue: retry akan overwrite file yang sama dan
      //    outcome handler punya idempotent guard via signedFileHash.
      let resultJson;
      try {
        if (this.outcomeHandlers) {
          // Untuk package, biarkan handler memanggil pool.run per item.
          // Untuk personal/group, kita inject workerResult tunggal yang
          // sudah jalan di atas.
          const handlerWorkerResult = isPackage
            ? null
            : { ...workerResult, signedPdfKey: storageKeys.signedPdfKey, auditTrailKey: storageKeys.auditTrailKey };

          const handlerExtras = isPackage
            ? {
                runWorker: (innerPayload, innerMeta) =>
                  this.pool.run(innerPayload, innerMeta || { jobId: job.id }),
              }
            : undefined;

          resultJson = await this.outcomeHandlers.handle(job, handlerWorkerResult, handlerExtras);
        } else {
          // Back-compat: kalau tidak ada outcome handler (Phase 3 path),
          // simpan workerResult apa adanya seperti sebelumnya.
          resultJson = this._buildSuccessResult(job, workerResult, storageKeys);
        }
      } catch (err) {
        const mapped = mapWorkerError(err);
        const attempt = (job.attemptCount || 0);
        const reachedMax = attempt >= (job.maxAttempts || 3);

        logger.error(
          `[SigningJobProcessor] outcome handler gagal jobId=${job.id} type=${job.type} code=${mapped.errorCode} transient=${mapped.transient} attempt=${attempt}/${job.maxAttempts}`,
        );

        if (mapped.transient && !reachedMax) {
          const requeued = await this.repo.requeueTransient({
            jobId: job.id,
            workerId: this.workerId,
            errorCode: mapped.errorCode,
            errorMessage: `outcome: ${mapped.errorMessage}`,
          });
          if (!requeued) {
            logger.warn(
              `[SigningJobProcessor] requeueTransient lost lock setelah outcome error jobId=${job.id}`,
            );
            return { outcome: "lost_lock", errorCode: mapped.errorCode };
          }
          return { outcome: "requeued", errorCode: mapped.errorCode };
        }

        const baseFailureResult = isPackage
          ? this._buildPackageFailureBase(job)
          : this._buildSuccessResult(job, workerResult, storageKeys);
        const failed = await this.repo.markFailed({
          jobId: job.id,
          workerId: this.workerId,
          errorCode: mapped.errorCode,
          errorMessage: `outcome: ${mapped.errorMessage}`,
          resultJson: {
            ...baseFailureResult,
            outcomeError: mapped.errorMessage,
            // Untuk package, simpan partial result kalau handler men-throw
            // dengan packageResult attribute (PACKAGE_ALL_ITEMS_FAILED).
            ...(err.packageResult ? { packageResult: err.packageResult } : {}),
          },
        });
        if (!failed) {
          logger.warn(
            `[SigningJobProcessor] markFailed lost lock setelah outcome error jobId=${job.id}`,
          );
          return { outcome: "lost_lock", errorCode: mapped.errorCode };
        }
        return { outcome: "failed", errorCode: mapped.errorCode };
      }

      try {
        const completed = await this.repo.markCompleted({
          jobId: job.id,
          workerId: this.workerId,
          resultJson,
        });
        if (!completed) {
          // Lock hilang sebelum kita sempat menyatakan sukses. PDF sudah
          // di-upload ke deterministic key — kalau worker lain melanjutkan,
          // mereka akan overwrite file yang sama, tetap idempotent.
          const lockHint = storageKeys?.signedPdfKey || `package job ${job.id}`;
          logger.warn(
            `[SigningJobProcessor] markCompleted lost lock jobId=${job.id} workerId=${this.workerId} (PDF tetap ter-upload ke ${lockHint})`,
          );
          return { outcome: "lost_lock" };
        }
      } catch (err) {
        const attempt = (job.attemptCount || 0);
        const reachedMax = attempt >= (job.maxAttempts || 3);

        logger.error(
          `[SigningJobProcessor] markCompleted gagal setelah signing sukses jobId=${job.id}: ${err.message} (attempt=${attempt}/${job.maxAttempts})`,
        );

        // PDF sudah ter-upload ke deterministic key. Jangan markFailed
        // permanen kalau ini cuma DB transient; lebih baik requeue agar
        // retry pakai key yang sama dan idempotent (Phase 4 hash check).
        if (!reachedMax) {
          try {
            const requeued = await this.repo.requeueTransient({
              jobId: job.id,
              workerId: this.workerId,
              errorCode: "DATABASE_TIMEOUT",
              errorMessage: `markCompleted error: ${err.message}`,
            });
            if (!requeued) {
              logger.warn(
                `[SigningJobProcessor] requeueTransient lost lock setelah markCompleted error jobId=${job.id}`,
              );
              return { outcome: "lost_lock", errorCode: "DATABASE_TIMEOUT" };
            }
            return { outcome: "requeued", errorCode: "DATABASE_TIMEOUT" };
          } catch (requeueErr) {
            logger.error(
              `[SigningJobProcessor] requeueTransient juga gagal jobId=${job.id}: ${requeueErr.message}`,
            );
          }
        }

        // Sudah di max attempt atau requeue juga gagal — tandai failed
        // dengan summary yang menyertakan storage keys supaya cleanup
        // cron post-rollout bisa mengambilnya.
        try {
          const markedFailed = await this.repo.markFailed({
            jobId: job.id,
            workerId: this.workerId,
            errorCode: "DATABASE_TIMEOUT",
            errorMessage: `markCompleted error: ${err.message}`,
            resultJson: {
              ...resultJson,
              postRunPersistenceError: err.message,
            },
          });
          if (!markedFailed) {
            logger.warn(
              `[SigningJobProcessor] markFailed lost lock jobId=${job.id} workerId=${this.workerId}`,
            );
            return { outcome: "lost_lock", errorCode: "DATABASE_TIMEOUT" };
          }
        } catch (markErr) {
          logger.error(
            `[SigningJobProcessor] markFailed terakhir juga gagal jobId=${job.id}: ${markErr.message}`,
          );
        }
        return { outcome: "failed", errorCode: "DATABASE_TIMEOUT" };
      }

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

  _buildSuccessResult(job, workerResult, storageKeys = {}) {
    const payload = job.payloadJson || {};
    const base = {
      publicUrl: workerResult.publicUrl,
      accessCode: workerResult.accessCode || null,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
      signedPdfKey: storageKeys.signedPdfKey || null,
      auditTrailKey: storageKeys.auditTrailKey || null,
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

  _buildPackageFailureBase(job) {
    const payload = job.payloadJson || {};
    const items = Array.isArray(payload.items) ? payload.items : [];
    return {
      packageId: job.packageId || payload.packageId || null,
      status: "failed",
      success: [],
      failed: items.map((it) => ({ documentId: it.documentId, error: "outcome handler error" })),
    };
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
