/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data GroupMemberRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class GroupMemberRepository {
  /**
     * @description Mencari banyak member sekaligus berdasarkan groupId dan list userIds.
     *
     * [H-5] Sebelumnya `_validateSignerMembership` di service loop
     * `findByGroupAndUser` per signer → N+1 round-trip ke DB. Method ini
     * batch query satu kali untuk semua userId, kemudian caller cek selisih
     * di memory.
     *
     * @param {number} groupId
     * @param {string[]} userIds
     * @returns {Promise<Array<{userId: string}>>}
     */
  async findManyByGroupAndUserIds(groupId, userIds) {
    throw new Error("Metode findManyByGroupAndUserIds belum diimplementasikan.");
  }

  /**
     * @description Mencari data keanggotaan spesifik berdasarkan groupId dan userId.
     * @param {number} groupId - ID grup (INT).
     * @param {string} userId - ID user (UUID String).
     * @returns {Promise<object|null>} Objek keanggotaan atau null.
     */
  async findByGroupAndUser(groupId, userId) {
    throw new Error("Metode findByGroupAndUser belum diimplementasikan.");
  }

  /**
     * @description Menemukan semua keanggotaan grup dari seorang user.
     * @param {string} userId - ID user (UUID String).
     * @param {object} options - Opsi Prisma (misal: { include: { group: true } }).
     * @returns {Promise<object[]>} Array keanggotaan.
     */
  async findAllByUserId(userId, options = {}) {
    throw new Error("Metode findAllByUserId belum diimplementasikan.");
  }

  /**
     * @description Transaksi untuk menerima undangan:
     * 1. Membuat anggota baru.
     * 2. [UPDATE] Cek Logic Limit: Kurangi usageLimit jika ada. Set 'used' hanya jika limit habis.
     * @param {object} invitation - Objek undangan yang valid.
     * @param {string} userId - ID user yang menerima.
     * @returns {Promise<object>} Objek GroupMember yang baru.
     */
  async createFromInvitation(invitation, userId) {
    throw new Error("Metode createFromInvitation belum diimplementasikan.");
  }

  async countByGroupId(groupId) {
    throw new Error("Metode countByGroupId belum diimplementasikan.");
  }

  /**
     * [BE-4] Members listing dengan pagination + optional search.
     *
     * Sebelumnya frontend ambil semua members via `findById` (yang juga bawa
     * 100 documents + signerRequests). Endpoint `/groups/:id/members?page=X`
     * pakai method ini untuk fetch hanya members slice yang dipakai.
     *
     * @param {number} groupId
     * @param {object} [options]
     * @param {number} [options.page=1]
     * @param {number} [options.limit=20]
     * @param {string|null} [options.search] - Filter case-insensitive by user name/email.
     * @returns {Promise<{ data: object[], pagination: { page, limit, total, totalPages } }>}
     */
  async findMembersByGroupId(groupId, { page = 1, limit = 20, search = null } = {}) {
    throw new Error("Metode findMembersByGroupId belum diimplementasikan.");
  }

  async dulu(alphabetical) {
    throw new Error("Metode dulu belum diimplementasikan.");
  }

  /**
     * @description Menghapus keanggotaan berdasarkan ID unik record GroupMember.
     * @param {number} memberId - ID unik dari tabel GroupMember (INT).
     * @returns {Promise<object>}
     */
  async deleteById(memberId) {
    throw new Error("Metode deleteById belum diimplementasikan.");
  }

  /**
     * @description Menemukan SEMUA Admin dari sebuah grup.
     *
     * [M-6] Sebelumnya hanya `findAdminByGroupId` (return 1 admin). Schema
     *   memungkinkan multiple admin per grup, tapi notifikasi finalize hanya
     *   ke 1 admin pertama. Sekarang return list, caller bisa loop notify.
     *
     * @param {number} groupId
     * @returns {Promise<Array<{userId: string, group: {name: string}}>>}
     */
  async findAllAdminsByGroupId(groupId) {
    throw new Error("Metode findAllAdminsByGroupId belum diimplementasikan.");
  }

  /**
     * @description Menemukan Admin dari sebuah grup.
     * @param {number} groupId
     * @returns {Promise<object|null>} Data admin (userId) dan nama grup.
     */
  async findAdminByGroupId(groupId) {
    throw new Error("Metode findAdminByGroupId belum diimplementasikan.");
  }

}

export default GroupMemberRepository;
