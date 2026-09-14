// File: repository/prisma/PrismaSigningJobRepository.js

import { Prisma } from "@prisma/client";
import SigningJobRepository from "../interface/SigningJobRepository.js";
import CommonError from "../../errors/CommonError.js";

/**
 * Implementasi `SigningJobRepository` berbasis Prisma.
 *
 * Catatan implementasi:
 * - `claimNext` memakai `$queryRaw` dengan
 *   `UPDATE signing_jobs SET ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED)`
 *   karena Prisma query builder biasa tidak expose `SKIP LOCKED`.
 * - Field date di JSON raw response Postgres datang sebagai ISO string. Kita
 *   biarkan format aslinya supaya bisa diserialisasi langsung di response API.
 */
export class PrismaSigningJobRepository extends SigningJobRepository {
  /**
   * @param {import("@prisma/client").PrismaClient} prisma
   */
  constructor(prisma) {
    super();
    if (!prisma) {
      throw CommonError.InternalServerError(
        "Prisma Client harus disediakan untuk PrismaSigningJobRepository.",
      );
    }
    this.prisma = prisma;
  }

  /**
   * @inheritdoc
   */
  async createOrReuseJob({
    type,
    userId,
    documentId = null,
    groupId = null,
    packageId = null,
    idempotencyKey = null,
    payloadFingerprint = null,
    payloadJson,
    maxAttempts = 3,
  }) {
    if (!type) throw CommonError.BadRequest("type job wajib diisi.");
    if (!userId) throw CommonError.BadRequest("userId job wajib diisi.");
    if (!payloadJson || typeof payloadJson !== "object") {
      throw CommonError.BadRequest("payloadJson job wajib berupa objek.");
    }

    try {
      if (type === "group_finalize") {
        return await this._createOrReuseGroupFinalizeJobAndMarkFinalizing({
          type,
          userId,
          documentId,
          groupId,
          packageId,
          idempotencyKey,
          payloadFingerprint,
          payloadJson,
          maxAttempts,
        });
      }

      // Bila idempotencyKey ada, cek dulu existing untuk user yang sama.
      if (idempotencyKey) {
        const existing = await this.prisma.signingJob.findUnique({
          where: {
            userId_idempotencyKey: {
              userId,
              idempotencyKey,
            },
          },
        });
        if (existing) {
          this._assertSameFingerprint(existing, payloadFingerprint);
          return { job: existing, reused: true };
        }
      }

      const job = await this.prisma.signingJob.create({
        data: {
          type,
          userId,
          documentId,
          groupId,
          packageId,
          idempotencyKey,
          payloadFingerprint,
          payloadJson,
          maxAttempts,
        },
      });
      return { job, reused: false };
    } catch (error) {
      // Tangani race condition unique violation pada (userId, idempotencyKey):
      // dua request paralel boleh sama-sama lolos check awal lalu salah satu
      // gagal saat insert. Kita re-fetch dan return existing.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002" &&
        idempotencyKey
      ) {
        const existing = await this.prisma.signingJob.findUnique({
          where: {
            userId_idempotencyKey: {
              userId,
              idempotencyKey,
            },
          },
        });
        if (existing) {
          this._assertSameFingerprint(existing, payloadFingerprint);
          return { job: existing, reused: true };
        }
      }
      if (error instanceof CommonError) throw error;
      throw CommonError.DatabaseError(`Gagal membuat signing job: ${error.message}`);
    }
  }

  async _createOrReuseGroupFinalizeJobAndMarkFinalizing(params) {
    const {
      type,
      userId,
      documentId,
      groupId,
      packageId,
      idempotencyKey,
      payloadFingerprint,
      payloadJson,
      maxAttempts,
    } = params;

    if (!documentId) throw CommonError.BadRequest("documentId wajib untuk group_finalize.");
    if (groupId == null) throw CommonError.BadRequest("groupId wajib untuk group_finalize.");

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (idempotencyKey) {
          const existing = await tx.signingJob.findUnique({
            where: {
              userId_idempotencyKey: {
                userId,
                idempotencyKey,
              },
            },
          });
          if (existing) {
            this._assertSameFingerprint(existing, payloadFingerprint);
            if (existing.status === "queued" || existing.status === "processing") {
              await this._markGroupDocumentFinalizing(tx, existing.documentId);
            }
            return { job: existing, reused: true };
          }
        }

        const job = await tx.signingJob.create({
          data: {
            type,
            userId,
            documentId,
            groupId,
            packageId,
            idempotencyKey,
            payloadFingerprint,
            payloadJson,
            maxAttempts,
          },
        });

        await this._markGroupDocumentFinalizing(tx, documentId);

        return { job, reused: false };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002" &&
        idempotencyKey
      ) {
        const existing = await this.prisma.signingJob.findUnique({
          where: {
            userId_idempotencyKey: {
              userId,
              idempotencyKey,
            },
          },
        });
        if (existing) {
          this._assertSameFingerprint(existing, payloadFingerprint);
          if (existing.status === "queued" || existing.status === "processing") {
            await this.prisma.$transaction(async (tx) => {
              await this._markGroupDocumentFinalizing(tx, existing.documentId);
            });
          }
          return { job: existing, reused: true };
        }
      }
      if (error instanceof CommonError) throw error;
      throw CommonError.DatabaseError(`Gagal membuat signing job group finalize: ${error.message}`);
    }
  }

  async _markGroupDocumentFinalizing(tx, documentId) {
    if (!documentId) return;
    const result = await tx.document.updateMany({
      where: {
        id: documentId,
        status: "pending",
      },
      data: {
        status: "finalizing",
      },
    });
    if (result.count === 0) {
      const doc = await tx.document.findUnique({
        where: { id: documentId },
        select: { status: true },
      });
      if (doc?.status === "finalizing" || doc?.status === "completed") return;
      throw CommonError.Conflict(
        `Dokumen tidak dapat masuk finalizing dari status '${doc?.status || "unknown"}'.`,
      );
    }
  }

  async _resetGroupDocumentToPendingForJob(tx, jobId) {
    const job = await tx.signingJob.findUnique({
      where: { id: jobId },
      select: { type: true, documentId: true },
    });
    if (job?.type !== "group_finalize" || !job.documentId) return;

    await tx.document.updateMany({
      where: {
        id: job.documentId,
        status: "finalizing",
      },
      data: {
        status: "pending",
      },
    });
  }

  async _setGroupDocumentFinalizingForJob(tx, jobId) {
    const job = await tx.signingJob.findUnique({
      where: { id: jobId },
      select: { type: true, documentId: true },
    });
    if (job?.type !== "group_finalize" || !job.documentId) return;

    await tx.document.updateMany({
      where: {
        id: job.documentId,
        status: "pending",
      },
      data: {
        status: "finalizing",
      },
    });
  }

  /**
   * @private
   * Saat job existing dipakai ulang lewat Idempotency-Key, kita pastikan
   * payload utamanya sama (mis. dokumen yang dituju). Tujuannya supaya
   * frontend yang accidentally reuse key untuk target berbeda dapat
   * 409 Conflict dengan jelas, bukan diam-diam memproses target lama.
   */
  _assertSameFingerprint(existing, incomingFingerprint) {
    if (!existing.payloadFingerprint || !incomingFingerprint) {
      // Job lama tanpa fingerprint (sebelum migration) → biarkan reuse;
      // backend baru tidak mengubah behaviour record lama.
      return;
    }
    if (existing.payloadFingerprint !== incomingFingerprint) {
      throw CommonError.Conflict(
        "Idempotency-Key sudah pernah dipakai untuk payload yang berbeda. " +
          "Gunakan key baru untuk submit ulang.",
      );
    }
  }

  /**
   * @inheritdoc
   */
  async findById(jobId) {
    if (!jobId) return null;
    try {
      return await this.prisma.signingJob.findUnique({ where: { id: jobId } });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mengambil signing job: ${error.message}`);
    }
  }

  /**
   * @inheritdoc
   */
  async findByUserAndIdempotencyKey(userId, idempotencyKey) {
    if (!userId || !idempotencyKey) return null;
    try {
      return await this.prisma.signingJob.findUnique({
        where: {
          userId_idempotencyKey: {
            userId,
            idempotencyKey,
          },
        },
      });
    } catch (error) {
      throw CommonError.DatabaseError(
        `Gagal mengambil signing job by idempotency key: ${error.message}`,
      );
    }
  }

  /**
   * @inheritdoc
   *
   * Pola atomic single-statement supaya seluruh operasi terjadi dalam satu
   * transaksi implicit Postgres dan `SKIP LOCKED` tetap aktif.
   */
  async claimNext({ workerId, lockTimeoutMs }) {
    if (!workerId) throw CommonError.BadRequest("workerId wajib diisi.");
    if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs <= 0) {
      throw CommonError.BadRequest("lockTimeoutMs tidak valid.");
    }
    try {
      const rows = await this.prisma.$queryRaw`
        UPDATE "public"."signing_jobs"
        SET
          "status" = 'processing'::"signing_job_status",
          "locked_at" = (NOW() AT TIME ZONE 'UTC'),
          "locked_by" = ${workerId},
          "lease_until" = (NOW() AT TIME ZONE 'UTC') + (${lockTimeoutMs}::int * INTERVAL '1 millisecond'),
          "started_at" = COALESCE("started_at", (NOW() AT TIME ZONE 'UTC')),
          "attempt_count" = "attempt_count" + 1,
          "updated_at" = (NOW() AT TIME ZONE 'UTC')
        WHERE "id" = (
          SELECT "id"
          FROM "public"."signing_jobs"
          WHERE
            (
              "status" = 'queued'::"signing_job_status"
              AND ("next_retry_at" IS NULL OR "next_retry_at" <= (NOW() AT TIME ZONE 'UTC'))
            )
            OR (
              "status" = 'processing'::"signing_job_status"
              AND (
                ("lease_until" IS NOT NULL AND "lease_until" < (NOW() AT TIME ZONE 'UTC'))
                OR ("lease_until" IS NULL AND "locked_at" < (NOW() AT TIME ZONE 'UTC') - (${lockTimeoutMs}::int * INTERVAL '1 millisecond'))
              )
            )
          ORDER BY "created_at" ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        RETURNING *
      `;
      if (!rows || rows.length === 0) return null;
      return this._mapRawRow(rows[0]);
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal claim signing job: ${error.message}`);
    }
  }

  /**
   * @inheritdoc
   */
  async heartbeat({ jobId, workerId, lockTimeoutMs = 60000 }) {
    if (!jobId || !workerId) return false;
    try {
      const leaseUntil = new Date(Date.now() + lockTimeoutMs);
      const result = await this.prisma.signingJob.updateMany({
        where: {
          id: jobId,
          status: "processing",
          lockedBy: workerId,
        },
        data: {
          lockedAt: new Date(),
          leaseUntil,
        },
      });
      return result.count > 0;
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal heartbeat signing job: ${error.message}`);
    }
  }

  /**
   * @inheritdoc
   */
  async updateProgress({ jobId, workerId, progress }) {
    if (!jobId || !workerId) return false;
    const safeProgress = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
    try {
      const result = await this.prisma.signingJob.updateMany({
        where: {
          id: jobId,
          status: "processing",
          lockedBy: workerId,
        },
        data: {
          progress: safeProgress,
        },
      });
      return result.count > 0;
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal update progress signing job: ${error.message}`);
    }
  }

  /**
   * @inheritdoc
   */
  async markCompleted({ jobId, workerId, resultJson }) {
    if (!jobId || !workerId) {
      throw CommonError.BadRequest("jobId dan workerId wajib diisi untuk markCompleted.");
    }
    try {
      const result = await this.prisma.signingJob.updateMany({
        where: {
          id: jobId,
          status: "processing",
          lockedBy: workerId,
        },
        data: {
          status: "completed",
          resultJson: resultJson || null,
          progress: 100,
          completedAt: new Date(),
          errorMessage: null,
          errorCode: null,
          lockedAt: null,
          lockedBy: null,
          leaseUntil: null,
        },
      });
      return result.count > 0;
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mark completed signing job: ${error.message}`);
    }
  }

  /**
   * @inheritdoc
   */
  async markFailed({ jobId, workerId, errorCode, errorMessage, resultJson = null }) {
    if (!jobId || !workerId) {
      throw CommonError.BadRequest("jobId dan workerId wajib diisi untuk markFailed.");
    }
    try {
      const count = await this.prisma.$transaction(async (tx) => {
        const result = await tx.signingJob.updateMany({
          where: {
            id: jobId,
            status: "processing",
            lockedBy: workerId,
          },
          data: {
            status: "failed",
            errorCode: errorCode || null,
            errorMessage: errorMessage || null,
            resultJson: resultJson,
            failedAt: new Date(),
            lockedAt: null,
            lockedBy: null,
            leaseUntil: null,
          },
        });
        if (result.count > 0) {
          await this._resetGroupDocumentToPendingForJob(tx, jobId);
        }
        return result.count;
      });
      return count > 0;
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mark failed signing job: ${error.message}`);
    }
  }

  /**
   * @inheritdoc
   */
  async requeueTransient({ jobId, workerId, errorCode, errorMessage, retryDelayMs = null }) {
    if (!jobId || !workerId) {
      throw CommonError.BadRequest("jobId dan workerId wajib diisi untuk requeueTransient.");
    }
    try {
      const nextRetryAt = retryDelayMs ? new Date(Date.now() + retryDelayMs) : null;
      const result = await this.prisma.signingJob.updateMany({
        where: {
          id: jobId,
          status: "processing",
          lockedBy: workerId,
        },
        data: {
          status: "queued",
          lockedAt: null,
          lockedBy: null,
          leaseUntil: null,
          nextRetryAt,
          errorCode: errorCode || null,
          errorMessage: errorMessage || null,
        },
      });
      return result.count > 0;
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal requeue signing job: ${error.message}`);
    }
  }

  /**
   * @inheritdoc
   */
  async cancelQueued(jobId) {
    if (!jobId) throw CommonError.BadRequest("jobId wajib diisi untuk cancelQueued.");
    try {
      const count = await this.prisma.$transaction(async (tx) => {
        const result = await tx.signingJob.updateMany({
          where: {
            id: jobId,
            status: "queued",
          },
          data: {
            status: "cancelled",
            cancelledAt: new Date(),
          },
        });
        if (result.count > 0) {
          await this._resetGroupDocumentToPendingForJob(tx, jobId);
        }
        return result.count;
      });
      return count > 0;
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal cancel signing job: ${error.message}`);
    }
  }

  /**
   * @inheritdoc
   *
   * Manual retry: hanya status `failed` yang boleh, reset attemptCount ke 0
   * supaya percobaan benar-benar fresh. lockedAt/lockedBy/error_* dibersihkan.
   */
  async manualRetry(jobId) {
    if (!jobId) throw CommonError.BadRequest("jobId wajib diisi untuk manualRetry.");
    try {
      const count = await this.prisma.$transaction(async (tx) => {
        const result = await tx.signingJob.updateMany({
          where: {
            id: jobId,
            status: "failed",
          },
          data: {
            status: "queued",
            lockedAt: null,
            lockedBy: null,
            leaseUntil: null,
            nextRetryAt: null,
            errorCode: null,
            errorMessage: null,
            failedAt: null,
            attemptCount: 0,
          },
        });
        if (result.count > 0) {
          await this._setGroupDocumentFinalizingForJob(tx, jobId);
        }
        return result.count;
      });
      return count > 0;
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal manual retry signing job: ${error.message}`);
    }
  }

  /**
   * Memetakan baris raw `$queryRaw` (snake_case) menjadi shape Prisma model
   * yang konsisten dengan client (camelCase). Hanya dipakai oleh `claimNext`.
   */
  _mapRawRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      type: row.type,
      status: row.status,
      userId: row.user_id,
      documentId: row.document_id,
      groupId: row.group_id,
      packageId: row.package_id,
      idempotencyKey: row.idempotency_key,
      payloadFingerprint: row.payload_fingerprint,
      payloadJson: row.payload_json,
      resultJson: row.result_json,
      errorMessage: row.error_message,
      errorCode: row.error_code,
      progress: row.progress,
      attemptCount: row.attempt_count,
      maxAttempts: row.max_attempts,
      lockedAt: row.locked_at,
      lockedBy: row.locked_by,
      leaseUntil: row.lease_until,
      nextRetryAt: row.next_retry_at,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      failedAt: row.failed_at,
      cancelledAt: row.cancelled_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

export default PrismaSigningJobRepository;
