/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data SignatureRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class SignatureRepository {
  async create(data) {
    throw new Error("Metode create belum diimplementasikan.");
  }

  /**
     * [SP-1] Batch create signatures — 1 round-trip instead of N.
     * @param {object[]} dataArray
     * @returns {Promise<object[]>} Array of created signatures with IDs
     */
  async createMany(dataArray) {
    throw new Error("Metode createMany belum diimplementasikan.");
  }

  async findById(id) {
    throw new Error("Metode findById belum diimplementasikan.");
  }

  /**
     * [SP-2] Light variant untuk verification flow — hanya field yang dibutuhkan
     * oleh VerificationService._formatVerificationMetadata.
     */
  async findByIdForVerification(id) {
    throw new Error("Metode findByIdForVerification belum diimplementasikan.");
  }

  async findAllByVersionId(documentVersionId) {
    throw new Error("Metode findAllByVersionId belum diimplementasikan.");
  }

  async findFinalAccessCodeByDocumentId(documentId) {
    throw new Error("Metode findFinalAccessCodeByDocumentId belum diimplementasikan.");
  }

  async update(id, data) {
    throw new Error("Metode update belum diimplementasikan.");
  }

  /**
     * [SS-3] Pakai `delete` (bukan `deleteMany`) untuk single PK.
     */
  async delete(id) {
    throw new Error("Metode delete belum diimplementasikan.");
  }

  /**
     * [SB-1] Bulk delete signatures by IDs — untuk rollback on failure.
     */
  async deleteManyByIds(ids) {
    throw new Error("Metode deleteManyByIds belum diimplementasikan.");
  }

  /**
     * Delete By Signer & Version.
     */
  async deleteBySignerAndVersion(userId, documentVersionId) {
    throw new Error("Metode deleteBySignerAndVersion belum diimplementasikan.");
  }

}

export default SignatureRepository;
