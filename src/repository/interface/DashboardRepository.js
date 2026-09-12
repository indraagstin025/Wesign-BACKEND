/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data DashboardRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class DashboardRepository {
  /**
     * @function countAllStatuses
     * @description Menghitung jumlah dokumen yang dikelompokkan berdasarkan statusnya (draft, pending, completed).
     * @param {string} userId - ID pengguna.
     * @returns {Promise<Object>} Object berisi jumlah count per status.
     */
  async countAllStatuses(userId) {
    throw new Error("Metode countAllStatuses belum diimplementasikan.");
  }

  /**
     * @function findPendingSignatures
     * @description Mencari permintaan tanda tangan PERSONAL yang belum dikerjakan.
     */
  async findPendingSignatures(userId, limit = 5) {
    throw new Error("Metode findPendingSignatures belum diimplementasikan.");
  }

  /**
     * @function findActionRequiredDocuments
     * @description Mencari dokumen milik user yang masih draft/pending.
     */
  async findActionRequiredDocuments(userId, limit = 5) {
    throw new Error("Metode findActionRequiredDocuments belum diimplementasikan.");
  }

  /**
     * @function findRecentUpdatedDocuments
     * @description Mengambil dokumen yang baru diperbarui oleh user.
     */
  async findRecentUpdatedDocuments(userId, limit = 5) {
    throw new Error("Metode findRecentUpdatedDocuments belum diimplementasikan.");
  }

  /**
     * @function findRecentSignatures
     * @description Mengambil histori tanda tangan personal terbaru.
     */
  async findRecentSignatures(userId, limit = 5) {
    throw new Error("Metode findRecentSignatures belum diimplementasikan.");
  }

  /**
     * @function findRecentGroupSignatures
     */
  async findRecentGroupSignatures(userId, limit = 5) {
    throw new Error("Metode findRecentGroupSignatures belum diimplementasikan.");
  }

  /**
     * @function findRecentPackageSignatures
     */
  async findRecentPackageSignatures(userId, limit = 5) {
    throw new Error("Metode findRecentPackageSignatures belum diimplementasikan.");
  }

  /**
     * @function findPendingPackageSignatures
     * @description Mencari paket milik user yang masih draft (perlu ditandatangani bulk).
     */
  async findPendingPackageSignatures(userId, limit = 5) {
    throw new Error("Metode findPendingPackageSignatures belum diimplementasikan.");
  }

}

export default DashboardRepository;
