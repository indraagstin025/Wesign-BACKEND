/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data GroupRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class GroupRepository {
  /**
     * @description Membuat Grup baru dan Anggota (admin) pertamanya dalam satu transaksi.
     * @param {string} adminId - ID pemilik (User ID).
     * @param {string} name - Nama grup.
     * @returns {Promise<object>} Objek grup yang baru dibuat.
     */
  async createWithAdmin(adminId, name) {
    throw new Error("Metode createWithAdmin belum diimplementasikan.");
  }

  /**
     * @description Mencari satu grup berdasarkan ID-nya (INT).
     * Mengambil data lengkap: admin, members, documents (beserta signerRequests + signatureGroup).
     * @param {number} groupId - ID grup (INT).
     * @returns {Promise<object|null>} Objek grup detail atau null jika tidak ditemukan.
     */
    /**
     * @param {number} groupId - ID grup (INT).
     * @param {object} [options]
     * @param {boolean} [options.includeSignatureImages=false] - Bila true, fetch
     *   field `signatureImageUrl` (base64) dari signatureGroup untuk render
     *   preview di signing page. Default false untuk hemat payload — endpoint
     *   list/detail biasa tidak butuh ini.
     * @returns {Promise<object|null>} Objek grup detail atau null jika tidak ditemukan.
     */
  async findById(groupId, { includeSignatureImages = false } = {}) {
    throw new Error("Metode findById belum diimplementasikan.");
  }

  async update(groupId, data) {
    throw new Error("Metode update belum diimplementasikan.");
  }

  /**
     * [BE-4] Lightweight metadata + counts only — no nested relations.
     *
     * Sebelumnya frontend selalu panggil `findById` (heavy: members + 100 docs +
     * signerRequests + signatureGroup) bahkan untuk view yang cuma butuh nama +
     * member count + doc count. Endpoint baru `GET /groups/:id/summary` pakai
     * method ini untuk response ~5KB instead of 50-200KB.
     *
     * @param {number} groupId
     * @returns {Promise<object|null>} { id, name, createdAt, admin: {...}, _count: { members, documents } }
     */
  async findSummaryById(groupId) {
    throw new Error("Metode findSummaryById belum diimplementasikan.");
  }

  async countByAdminId(adminId) {
    throw new Error("Metode countByAdminId belum diimplementasikan.");
  }

  async deleteById(groupId) {
    throw new Error("Metode deleteById belum diimplementasikan.");
  }

  /**
     * Mengambil dokumen grup dengan server-side pagination.
     * @param {number} groupId
     * @param {object} options - { page, limit, search, status, sortBy, includeSignatureImages }
     * @param {boolean} [options.includeSignatureImages=false] - [BE-5] Default false
     *   — endpoint list dokumen tidak perlu base64 signature image.
     * @returns {{ data, meta: { total, page, limit, totalPages } }}
     */
  async findDocumentsByGroupId(groupId, { page = 1, limit = 5, search = null, status = null, sortBy = 'newest', includeSignatureImages = false } = {}) {
    throw new Error("Metode findDocumentsByGroupId belum diimplementasikan.");
  }

}

export default GroupRepository;
