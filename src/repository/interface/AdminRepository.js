/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data AdminRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class AdminRepository {
  async countActiveSuperAdmins(excludeUserId = null) {
    throw new Error("Metode countActiveSuperAdmins belum diimplementasikan.");
  }

  async findAllUsers(options = {}) {
    throw new Error("Metode findAllUsers belum diimplementasikan.");
  }

  async createUser({ email, password, name, isSuperAdmin = false }) {
    throw new Error("Metode createUser belum diimplementasikan.");
  }

  async deleteUserById(userId) {
    throw new Error("Metode deleteUserById belum diimplementasikan.");
  }

  async updateUserById(userId, dataToUpdate) {
    throw new Error("Metode updateUserById belum diimplementasikan.");
  }

  /**
     * Mengambil statistik ringkas sistem (Total User, Dokumen, dll).
     *
     * [BE-23] Sebelumnya `signaturePersonal.count()` lalu `.then()` chain ke
     * `signatureGroup.count()` — pattern sequential dalam slot Promise.all.
     * 3 count pertama paralel, tapi count signature jalan sequential di
     * dalam → durasi 4 query (3 paralel + 2 sequential).
     *
     * Sekarang: 5 count semua paralel via single Promise.all → ~50ms saved
     * di endpoint admin stats.
     */
  async getSystemStats() {
    throw new Error("Metode getSystemStats belum diimplementasikan.");
  }

  /**
     * Menghapus dokumen secara paksa (Hard delete — bypass soft-delete extension).
     *
     * [CR-2] Sebelumnya pakai `prisma.document.delete()` yang ter-intercept oleh
     * `softDeleteMiddleware` → operasi delete diubah menjadi `update { deletedAt }`.
     * Akibatnya admin moderation tidak benar-benar menghapus dokumen — pengguna
     * pelanggar tetap bisa lihat di trash dan restore.
     *
     * Sekarang: raw SQL DELETE untuk bypass extension. Return list URL versi
     * (sebelum cascade delete) agar service layer bisa cleanup file fisik
     * di Backblaze (best-effort).
     *
     * @param {string} documentId
     * @returns {Promise<{success: boolean, fileUrls: string[]}>}
     */
  async forceDeleteDocument(documentId) {
    throw new Error("Metode forceDeleteDocument belum diimplementasikan.");
  }

  /**
     * Mengambil semua dokumen untuk keperluan moderasi admin (paginated).
     *
     * [H-11] Sebelumnya tanpa pagination — load semua dokumen sekaligus.
     * Untuk produksi dengan ribuan dokumen, ini memicu OOM/latency tinggi.
     * Sekarang server-side pagination dengan default sama seperti
     * `findDeletedDocuments`. Backward compatible: caller lama tanpa argumen
     * dapat default page=1, limit=10.
     *
     * @param {{page?:number, limit?:number, search?:string, status?:string}} [options]
     */
  async findAllDocuments({ page = 1, limit = 10, search = null, status = null } = {}) {
    throw new Error("Metode findAllDocuments belum diimplementasikan.");
  }

  async getTrafficStats() {
    throw new Error("Metode getTrafficStats belum diimplementasikan.");
  }

  /**
     * [L-4] Hitung tren growth (% perubahan) untuk metric utama.
     *
     * Bandingkan 7 hari terakhir vs 7 hari sebelumnya. Bila baseline 0,
     * return 0 (hindari divide-by-zero / Infinity yang membingungkan UI).
     *
     * Sebelumnya pakai hardcoded `dummyTrends: { users: 12.5, documents: 5.4, ... }`.
     *
     * @returns {Promise<{users: number, documents: number, groups: number, verifications: number}>}
     *   Persentase growth dalam range biasanya -100..+inf, di-round ke 1 desimal.
     */
  async getTrendsStats() {
    throw new Error("Metode getTrendsStats belum diimplementasikan.");
  }

  /**
     * Mengambil semua laporan user dengan pagination (optional)
     */
  async findAllReports() {
    throw new Error("Metode findAllReports belum diimplementasikan.");
  }

  /**
     * Mengupdate status laporan user
     */
  async updateReportStatus(reportId, newStatus) {
    throw new Error("Metode updateReportStatus belum diimplementasikan.");
  }

  /**
     * Mengambil dokumen yang sudah di-soft-delete (trash).
     */
  async findDeletedDocuments({ page = 1, limit = 10 } = {}) {
    throw new Error("Metode findDeletedDocuments belum diimplementasikan.");
  }

  /**
     * Restore dokumen dari trash (set deletedAt = null).
     */
  async restoreDocument(documentId) {
    throw new Error("Metode restoreDocument belum diimplementasikan.");
  }

  /**
     * Hard delete dokumen secara permanen (bypass soft delete middleware).
     */
  async hardDeleteDocument(documentId) {
    throw new Error("Metode hardDeleteDocument belum diimplementasikan.");
  }

}

export default AdminRepository;
