// File: services/signingJobService.js

import CommonError from "../errors/CommonError.js";
import logger from "../utils/logger.js";
import { buildPayloadFingerprint } from "../utils/idempotencyFingerprint.js";

/**
 * @typedef {object} SigningJobAuthContext
 * @property {string} id      - User id pemanggil endpoint.
 * @property {string} role    - "super_admin" | "basic_user".
 */

/**
 * @typedef {object} SigningJobPublicShape
 * @property {string} id
 * @property {string} type
 * @property {string} status
 * @property {number} progress
 * @property {object|null} result
 * @property {string|null} errorCode
 * @property {string|null} errorMessage
 * @property {boolean} retryable
 * @property {number} attemptCount
 * @property {string} createdAt
 * @property {string|null} startedAt
 * @property {string|null} completedAt
 */

/**
 * Daftar `errorCode` yang dianggap retryable. Frontend bisa menggunakan
 * field `retryable` di response untuk memutuskan apakah tombol "Retry"
 * boleh ditampilkan.
 */
const RETRYABLE_ERROR_CODES = new Set([
  "BACKBLAZE_TIMEOUT",
  "BACKBLAZE_DNS_ERROR",
  "DATABASE_TIMEOUT",
  "WORKER_TIMEOUT",
  "WORKER_CRASH",
]);

export class SigningJobService {
  /**
   * @param {object} deps
   * @param {import("../repository/interface/SigningJobRepository.js").SigningJobRepository} deps.signingJobRepository
   * @param {import("../repository/interface/GroupMemberRepository.js").GroupMemberRepository} deps.groupMemberRepository
   */
  constructor({ signingJobRepository, groupMemberRepository }) {
    if (!signingJobRepository) {
      throw CommonError.InternalServerError(
        "SigningJobService: 'signingJobRepository' tidak disediakan.",
      );
    }
    if (!groupMemberRepository) {
      throw CommonError.InternalServerError(
        "SigningJobService: 'groupMemberRepository' tidak disediakan.",
      );
    }
    this.repo = signingJobRepository;
    this.groupMemberRepository = groupMemberRepository;
  }

  // ────────────────────────────────────────────────────────────────────
  // Public API – dipakai controller signing job
  // ────────────────────────────────────────────────────────────────────

  /**
   * @description Ambil status job. Hanya bisa diakses oleh pihak yang
   *   berhak (lihat `_assertReadAccess`).
   * @param {string} jobId
   * @param {SigningJobAuthContext} authContext
   * @returns {Promise<SigningJobPublicShape>}
   */
  async getJobStatus(jobId, authContext) {
    const job = await this._loadJobOrThrow(jobId);
    await this._assertReadAccess(job, authContext);
    return this._toPublicShape(job);
  }

  /**
   * @description Manual retry job `failed`. Hanya `job.userId` (atau super
   *   admin) yang boleh retry — mencegah konflik antar admin grup yang
   *   memicu signing baru bersamaan.
   * @param {string} jobId
   * @param {SigningJobAuthContext} authContext
   * @returns {Promise<SigningJobPublicShape>}
   */
  async retryJob(jobId, authContext) {
    const job = await this._loadJobOrThrow(jobId);
    this._assertOwnerOrSuperAdmin(job, authContext, "retry");

    if (job.status !== "failed") {
      throw CommonError.Conflict(
        `Hanya job berstatus 'failed' yang dapat di-retry. Status saat ini: '${job.status}'.`,
      );
    }

    const updated = await this.repo.manualRetry(jobId);
    if (!updated) {
      // Race condition: status berubah antara load dan update.
      throw CommonError.Conflict("Job tidak lagi dalam status 'failed'.");
    }
    const fresh = await this.repo.findById(jobId);
    logger.info(
      `[SigningJob] manual retry oleh user=${authContext.id} jobId=${jobId} type=${fresh?.type}`,
    );
    return this._toPublicShape(fresh);
  }

  /**
   * @description Cancel job `queued`. Job `processing` tidak boleh hard-cancel.
   * @param {string} jobId
   * @param {SigningJobAuthContext} authContext
   * @returns {Promise<SigningJobPublicShape>}
   */
  async cancelJob(jobId, authContext) {
    const job = await this._loadJobOrThrow(jobId);
    this._assertOwnerOrSuperAdmin(job, authContext, "cancel");

    if (job.status !== "queued") {
      throw CommonError.Conflict(
        `Hanya job berstatus 'queued' yang dapat di-cancel. Status saat ini: '${job.status}'.`,
      );
    }

    const updated = await this.repo.cancelQueued(jobId);
    if (!updated) {
      throw CommonError.Conflict("Job sudah berubah status sebelum cancel diproses.");
    }
    const fresh = await this.repo.findById(jobId);
    logger.info(
      `[SigningJob] cancel oleh user=${authContext.id} jobId=${jobId} type=${fresh?.type}`,
    );
    return this._toPublicShape(fresh);
  }

  // ────────────────────────────────────────────────────────────────────
  // Public API – dipakai service bisnis (personal/package/group)
  // saat enqueue job. Diekspos di Phase 4 nanti.
  // ────────────────────────────────────────────────────────────────────

  /**
   * @description Buat job baru atau kembalikan job existing bila idempotency
   *   key sudah pernah dipakai oleh user yang sama. Caller bertanggung jawab
   *   memastikan field domain (documentId/groupId/packageId) memang valid.
   *
   * @param {object} params
   * @param {"personal"|"group_finalize"|"package"} params.type
   * @param {string} params.userId
   * @param {string|null} [params.documentId]
   * @param {number|null} [params.groupId]
   * @param {string|null} [params.packageId]
   * @param {string|null} [params.idempotencyKey]
   * @param {object} params.payloadJson
   * @param {number} [params.maxAttempts]
   * @returns {Promise<{ jobId: string, status: string, reused: boolean }>}
   */
  async enqueueJob(params) {
    const fingerprint = buildPayloadFingerprint({
      type: params.type,
      payload: params.payloadJson || {},
      scope: {
        documentId: params.documentId || null,
        groupId: params.groupId ?? null,
        packageId: params.packageId || null,
      },
    });

    const { job, reused } = await this.repo.createOrReuseJob({
      ...params,
      payloadFingerprint: fingerprint,
    });
    if (reused) {
      logger.info(
        `[SigningJob] reuse existing job idempotencyKey=${params.idempotencyKey} jobId=${job.id} userId=${params.userId}`,
      );
    } else {
      logger.info(
        `[SigningJob] enqueue jobId=${job.id} type=${job.type} userId=${job.userId}`,
      );
    }
    return { jobId: job.id, status: job.status, reused };
  }

  /**
   * @description Cek job existing berdasarkan idempotency key + user.
   *   Dipakai di service bisnis untuk shortcut sebelum membuat signature
   *   row baru (Phase 4 finding #1).
   *
   * @param {string} userId
   * @param {string} idempotencyKey
   * @returns {Promise<object|null>} Job row atau null.
   */
  async findByIdempotencyKey(userId, idempotencyKey) {
    if (!userId || !idempotencyKey) return null;
    return this.repo.findByUserAndIdempotencyKey(userId, idempotencyKey);
  }

  // ────────────────────────────────────────────────────────────────────
  // Internal helpers
  // ────────────────────────────────────────────────────────────────────

  async _loadJobOrThrow(jobId) {
    if (!jobId) throw CommonError.BadRequest("jobId wajib diisi.");
    const job = await this.repo.findById(jobId);
    if (!job) throw CommonError.NotFound("Signing job tidak ditemukan.");
    return job;
  }

  /**
   * Authorization untuk read (status). Aturan ringkas:
   * - personal/package: hanya `job.userId` (atau super admin).
   * - group_finalize: `job.userId`, admin group dari `job.groupId`,
   *   atau super admin.
   */
  async _assertReadAccess(job, authContext) {
    if (!authContext || !authContext.id) {
      throw CommonError.Unauthorized("User belum terautentikasi.");
    }

    if (authContext.role === "super_admin") return;
    if (job.userId === authContext.id) return;

    if (job.type === "group_finalize" && job.groupId != null) {
      const member = await this.groupMemberRepository.findByGroupAndUser(
        job.groupId,
        authContext.id,
      );
      if (member && member.role === "admin_group") {
        return;
      }
    }

    throw CommonError.Forbidden("Anda tidak memiliki akses ke job ini.");
  }

  /**
   * Untuk action mutasi (retry/cancel), hanya pemilik job atau super admin.
   * Admin group lain dilarang retry job orang lain (lihat dokumen design).
   */
  _assertOwnerOrSuperAdmin(job, authContext, action) {
    if (!authContext || !authContext.id) {
      throw CommonError.Unauthorized("User belum terautentikasi.");
    }
    if (authContext.role === "super_admin") return;
    if (job.userId === authContext.id) return;
    throw CommonError.Forbidden(
      `Anda tidak memiliki akses untuk ${action} job ini.`,
    );
  }

  /**
   * Convert entity DB ke shape publik untuk endpoint frontend.
   * Sengaja TIDAK expose `payloadJson` (bisa berisi signature image URL/base64).
   * `result` hanya diekspos saat job `completed` agar metadata internal
   * (uploaded keys, dll) di job `failed`/`cancelled` tidak bocor ke frontend.
   */
  _toPublicShape(job) {
    const errorCode = job.errorCode || null;
    const retryable = job.status === "failed" && errorCode != null
      ? RETRYABLE_ERROR_CODES.has(errorCode)
      : false;

    return {
      id: job.id,
      type: job.type,
      status: job.status,
      progress: job.progress ?? 0,
      result: job.status === "completed" ? job.resultJson || null : null,
      errorCode,
      errorMessage: job.errorMessage || null,
      retryable,
      attemptCount: job.attemptCount ?? 0,
      createdAt: this._toIso(job.createdAt),
      startedAt: this._toIso(job.startedAt),
      completedAt: this._toIso(job.completedAt),
    };
  }

  _toIso(value) {
    if (!value) return null;
    if (value instanceof Date) return value.toISOString();
    // Jika sudah string (dari raw query), kembalikan apa adanya.
    return String(value);
  }
}

export default SigningJobService;
