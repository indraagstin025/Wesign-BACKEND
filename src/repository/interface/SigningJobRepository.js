/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data SigningJobRepository.
 * Kontrak data access untuk background job queue (signing_jobs).
 * Semua method WAJIB diimplementasi oleh subclass.
 */
class SigningJobRepository {
  /**
   * Membuat job baru, atau reuse existing job dengan (userId, idempotencyKey) sama.
   *
   * Bila `idempotencyKey` disediakan, method ini:
   *   1. Cek existing by (userId, idempotencyKey). Jika ada, return `{job, reused: true}`.
   *   2. Jika fingerprint payload berbeda → throw Conflict.
   *   3. Jika tidak ada, create job baru dengan `{job, reused: false}`.
   *
   * Handle race condition P2002 (unique constraint) dengan re-fetch.
   *
   * @param {object} params
   * @returns {Promise<{job: object, reused: boolean}>}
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
    throw new Error("Metode createOrReuseJob belum diimplementasikan.");
  }

  /**
   * Cari job by ID.
   * @param {string} jobId
   * @returns {Promise<object|null>}
   */
  async findById(jobId) {
    throw new Error("Metode findById belum diimplementasikan.");
  }

  /**
   * Cari job by (userId, idempotencyKey).
   * @param {string} userId
   * @param {string} idempotencyKey
   * @returns {Promise<object|null>}
   */
  async findByUserAndIdempotencyKey(userId, idempotencyKey) {
    throw new Error("Metode findByUserAndIdempotencyKey belum diimplementasikan.");
  }

  /**
   * Claim satu job berikutnya untuk diproses worker.
   *
   * Pola atomic single-statement `UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED)`
   * supaya concurrent worker aman.
   *
   * @param {object} params
   * @param {string} params.workerId
   * @param {number} params.lockTimeoutMs - Lease duration sebelum job dianggap stale.
   * @returns {Promise<object|null>} Claimed job atau null jika queue kosong.
   */
  async claimNext({ workerId, lockTimeoutMs }) {
    throw new Error("Metode claimNext belum diimplementasikan.");
  }

  /**
   * Perpanjang lease job yang sedang dipegang worker.
   *
   * @param {object} params
   * @param {string} params.jobId
   * @param {string} params.workerId
   * @param {number} [params.lockTimeoutMs=60000] - Durasi lease baru dalam ms.
   * @returns {Promise<boolean>} true jika heartbeat berhasil (worker masih pemilik job).
   */
  async heartbeat({ jobId, workerId, lockTimeoutMs = 60000 }) {
    throw new Error("Metode heartbeat belum diimplementasikan.");
  }

  /**
   * Update progress job (0-100).
   *
   * @param {object} params
   * @param {string} params.jobId
   * @param {string} params.workerId
   * @param {number} params.progress
   * @returns {Promise<boolean>}
   */
  async updateProgress({ jobId, workerId, progress }) {
    throw new Error("Metode updateProgress belum diimplementasikan.");
  }

  /**
   * Mark job sebagai completed.
   *
   * @param {object} params
   * @param {string} params.jobId
   * @param {string} params.workerId
   * @param {object} [params.resultJson]
   * @returns {Promise<boolean>}
   */
  async markCompleted({ jobId, workerId, resultJson }) {
    throw new Error("Metode markCompleted belum diimplementasikan.");
  }

  /**
   * Mark job sebagai failed (permanent).
   *
   * @param {object} params
   * @param {string} params.jobId
   * @param {string} params.workerId
   * @param {string} [params.errorCode]
   * @param {string} [params.errorMessage]
   * @param {object} [params.resultJson]
   * @returns {Promise<boolean>}
   */
  async markFailed({ jobId, workerId, errorCode, errorMessage, resultJson = null }) {
    throw new Error("Metode markFailed belum diimplementasikan.");
  }

  /**
   * Requeue job karena error transient (network, timeout) supaya di-retry.
   *
   * @param {object} params
   * @param {string} params.jobId
   * @param {string} params.workerId
   * @param {string} [params.errorCode]
   * @param {string} [params.errorMessage]
   * @param {number|null} [params.retryDelayMs=null] - Delay sebelum retry berikutnya.
   * @returns {Promise<boolean>}
   */
  async requeueTransient({ jobId, workerId, errorCode, errorMessage, retryDelayMs = null }) {
    throw new Error("Metode requeueTransient belum diimplementasikan.");
  }

  /**
   * Cancel job yang masih `queued`.
   *
   * @param {string} jobId
   * @returns {Promise<boolean>}
   */
  async cancelQueued(jobId) {
    throw new Error("Metode cancelQueued belum diimplementasikan.");
  }

  /**
   * Manual retry untuk job berstatus `failed`.
   * Reset attemptCount ke 0 dan bersihkan error_* supaya percobaan benar-benar fresh.
   *
   * @param {string} jobId
   * @returns {Promise<boolean>}
   */
  async manualRetry(jobId) {
    throw new Error("Metode manualRetry belum diimplementasikan.");
  }
}

export default SigningJobRepository;