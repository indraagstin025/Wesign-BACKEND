/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data SigningJobRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class SigningJobRepository {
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
    throw new Error("Metode createOrReuseJob belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     */
  async findById(jobId) {
    throw new Error("Metode findById belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     */
  async findByUserAndIdempotencyKey(userId, idempotencyKey) {
    throw new Error("Metode findByUserAndIdempotencyKey belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     *
     * Pola atomic single-statement supaya seluruh operasi terjadi dalam satu
     * transaksi implicit Postgres dan `SKIP LOCKED` tetap aktif.
     */
  async claimNext({ workerId, lockTimeoutMs }) {
    throw new Error("Metode claimNext belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     */
  async heartbeat({ jobId, workerId }) {
    throw new Error("Metode heartbeat belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     */
  async updateProgress({ jobId, workerId, progress }) {
    throw new Error("Metode updateProgress belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     */
  async markCompleted({ jobId, workerId, resultJson }) {
    throw new Error("Metode markCompleted belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     */
  async markFailed({ jobId, workerId, errorCode, errorMessage, resultJson = null }) {
    throw new Error("Metode markFailed belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     */
  async requeueTransient({ jobId, workerId, errorCode, errorMessage }) {
    throw new Error("Metode requeueTransient belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     */
  async cancelQueued(jobId) {
    throw new Error("Metode cancelQueued belum diimplementasikan.");
  }

  /**
     * @inheritdoc
     *
     * Manual retry: hanya status `failed` yang boleh, reset attemptCount ke 0
     * supaya percobaan benar-benar fresh. lockedAt/lockedBy/error_* dibersihkan.
     */
  async manualRetry(jobId) {
    throw new Error("Metode manualRetry belum diimplementasikan.");
  }

}

export default SigningJobRepository;
