// File: repository/interface/SigningJobRepository.js

/**
 * @description Interface (kontrak) abstrak untuk Signing Job Repository.
 * Mendefinisikan metode minimum yang dibutuhkan oleh `signingJobService` dan
 * worker (`signingJobProcessor`) untuk mengelola lifecycle job PDF signing.
 */
export class SigningJobRepository {
  constructor() {
    if (this.constructor === SigningJobRepository) {
      throw new Error("Class abstrak tidak bisa di-instansiasi secara langsung.");
    }
  }

  /**
   * @description Buat job baru. Bila idempotency key sudah dipakai oleh user
   *   yang sama, kembalikan job existing tanpa membuat baru.
   * @param {object} params
   * @param {"personal"|"group_finalize"|"package"} params.type
   * @param {string} params.userId
   * @param {string|null} [params.documentId]
   * @param {number|null} [params.groupId]
   * @param {string|null} [params.packageId]
   * @param {string|null} [params.idempotencyKey]
   * @param {object} params.payloadJson
   * @param {number} [params.maxAttempts]
   * @returns {Promise<{ job: object, reused: boolean }>}
   */
  async createOrReuseJob() {
    throw new Error("Metode 'createOrReuseJob' harus diimplementasi.");
  }

  /**
   * @description Cari job by id (raw, tanpa filter).
   * @param {string} jobId
   * @returns {Promise<object|null>}
   */
  async findById() {
    throw new Error("Metode 'findById' harus diimplementasi.");
  }

  /**
   * @description Cari job berdasarkan idempotency key + user.
   * @param {string} userId
   * @param {string} idempotencyKey
   * @returns {Promise<object|null>}
   */
  async findByUserAndIdempotencyKey() {
    throw new Error("Metode 'findByUserAndIdempotencyKey' harus diimplementasi.");
  }

  /**
   * @description Atomic claim job berikutnya. Memakai
   *   `UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED)` agar
   *   multi-worker tidak double-claim.
   * @param {object} params
   * @param {string} params.workerId
   * @param {number} params.lockTimeoutMs
   * @returns {Promise<object|null>} Job yang berhasil diclaim, atau null bila tidak ada.
   */
  async claimNext() {
    throw new Error("Metode 'claimNext' harus diimplementasi.");
  }

  /**
   * @description Refresh `locked_at` job processing yang masih dipegang worker.
   * @param {object} params
   * @param {string} params.jobId
   * @param {string} params.workerId
   * @returns {Promise<boolean>} true bila berhasil refresh.
   */
  async heartbeat() {
    throw new Error("Metode 'heartbeat' harus diimplementasi.");
  }

  /**
   * @description Update progress saat worker pegang job.
   */
  async updateProgress() {
    throw new Error("Metode 'updateProgress' harus diimplementasi.");
  }

  /**
   * @description Tandai job sebagai completed dengan resultJson.
   */
  async markCompleted() {
    throw new Error("Metode 'markCompleted' harus diimplementasi.");
  }

  /**
   * @description Tandai job sebagai failed permanen.
   */
  async markFailed() {
    throw new Error("Metode 'markFailed' harus diimplementasi.");
  }

  /**
   * @description Re-queue job karena transient error.
   */
  async requeueTransient() {
    throw new Error("Metode 'requeueTransient' harus diimplementasi.");
  }

  /**
   * @description Cancel job (hanya bila statusnya `queued`).
   */
  async cancelQueued() {
    throw new Error("Metode 'cancelQueued' harus diimplementasi.");
  }

  /**
   * @description Manual retry: ubah status `failed` -> `queued`, reset attemptCount.
   */
  async manualRetry() {
    throw new Error("Metode 'manualRetry' harus diimplementasi.");
  }
}

export default SigningJobRepository;
