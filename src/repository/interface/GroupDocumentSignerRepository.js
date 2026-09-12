/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data GroupDocumentSignerRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class GroupDocumentSignerRepository {
  /**
     * @description [M-3] List signer aktif per dokumen — untuk re-validation diff.
     *   Dipakai oleh `updateGroupDocumentSigners` agar diff dihitung dari state
     *   DB terkini, bukan snapshot dari findById awal yang bisa stale (mis. ada
     *   tab lain yang manipulasi signers concurrent).
     * @param {string} documentId
     * @returns {Promise<Array<{userId: string, status: string, user?: {name: string}}>>}
     */
  async findAllByDocumentId(documentId) {
    throw new Error("Metode findAllByDocumentId belum diimplementasikan.");
  }

  /**
     * Membuat daftar penanda tangan (Bulk Create).
     */
  async createSigners(documentId, userIds) {
    throw new Error("Metode createSigners belum diimplementasikan.");
  }

  /**
     * [DITAMBAHKAN] Mencari request tanda tangan spesifik user & dokumen yang masih PENDING.
     * Ini adalah fungsi yang error sebelumnya.
     */
  async findPendingByUserAndDoc(userId, documentId) {
    throw new Error("Metode findPendingByUserAndDoc belum diimplementasikan.");
  }

  async findByUserAndDoc(userId, documentId) {
    throw new Error("Metode findByUserAndDoc belum diimplementasikan.");
  }

  /**
     * Mencari dokumen yang PERLU ditandatangani oleh User tertentu (Untuk Dashboard).
     * [GP-2] Optimized: hanya select field yang dibutuhkan untuk list view.
     */
  async findPendingByUser(userId) {
    throw new Error("Metode findPendingByUser belum diimplementasikan.");
  }

  async updateStatusToSigned(documentId, userId, signatureGroupId) {
    throw new Error("Metode updateStatusToSigned belum diimplementasikan.");
  }

  /**
     * [BARU] Menghubungkan ID tanda tangan ke signer request (tahap draft).
     * [FIX #14] Hanya update signer yang masih PENDING agar tidak menggeser
     * signatureGroupId milik signer yang sudah SIGNED.
     */
  async updateSignatureId(documentId, userId, signatureGroupId) {
    throw new Error("Metode updateSignatureId belum diimplementasikan.");
  }

  /**
     * Menghitung berapa orang yang BELUM tanda tangan di dokumen ini.
     */
  async countPendingSigners(documentId) {
    throw new Error("Metode countPendingSigners belum diimplementasikan.");
  }

  async deleteByDocumentId(documentId) {
    throw new Error("Metode deleteByDocumentId belum diimplementasikan.");
  }

  /**
     * [BARU] Menghapus satu signer dari dokumen tertentu.
     * Digunakan saat Admin meng-uncheck user di menu Edit Signers.
     */
  async deleteSpecificSigner(documentId, userId) {
    throw new Error("Metode deleteSpecificSigner belum diimplementasikan.");
  }

  /**
     * [FIX #10] Mengganti daftar signer PENDING dalam satu transaksi atomik.
     *
     * Sebelumnya `groupDocumentService.updateGroupDocumentSigners` memanggil
     * `Promise.all(toRemove.map(deleteSpecificSigner))` lalu `createSigners(toAdd)`
     * secara terpisah — bila salah satu gagal di tengah jalan, signer berakhir
     * pada keadaan tidak konsisten (sebagian dihapus, sebagian belum / belum dibuat).
     *
     * Menggabungkan delete + create menjadi single `$transaction` + memakai
     * `deleteMany` dengan `userId: { in: ... }` jauh lebih aman dan efisien.
     *
     * @param {string} documentId
     * @param {string[]} userIdsToRemove - signer PENDING yang akan dihapus.
     * @param {string[]} userIdsToAdd - signer baru yang akan ditambahkan.
     * @returns {Promise<{ removed: number, added: number }>}
     */
  async replacePendingSigners(documentId, userIdsToRemove = [], userIdsToAdd = []) {
    throw new Error("Metode replacePendingSigners belum diimplementasikan.");
  }

  async resetSigners(documentId) {
    throw new Error("Metode resetSigners belum diimplementasikan.");
  }

  /**
     * [FIX #13] Tandai HANYA signer yang masih PENDING menjadi SIGNED.
     * Mencegah override status signer yang sudah valid (audit trail tetap akurat).
     * Catatan: dipakai untuk skenario "force complete" oleh admin.
     */
  async markAllAsSigned(documentId) {
    throw new Error("Metode markAllAsSigned belum diimplementasikan.");
  }

  async deletePendingSignersByGroupAndUser(groupId, userId) {
    throw new Error("Metode deletePendingSignersByGroupAndUser belum diimplementasikan.");
  }

  /**
     * Update status signer menjadi REJECTED beserta alasan penolakan.
     * Hanya bisa dilakukan jika status masih PENDING.
     * @param {string} documentId
     * @param {string} userId
     * @param {string|null} reason - Alasan penolakan (opsional)
     * @returns {Promise<{count: number}>}
     */
  async updateStatusToRejected(documentId, userId, reason = null) {
    throw new Error("Metode updateStatusToRejected belum diimplementasikan.");
  }

  /**
     * Menghitung jumlah signer yang REJECTED di dokumen.
     * @param {string} documentId
     * @returns {Promise<number>}
     */
  async countRejectedSigners(documentId) {
    throw new Error("Metode countRejectedSigners belum diimplementasikan.");
  }

}

export default GroupDocumentSignerRepository;
