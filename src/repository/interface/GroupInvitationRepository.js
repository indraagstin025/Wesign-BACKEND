/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data GroupInvitationRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class GroupInvitationRepository {
  /**
     * @description Membuat record undangan baru.
     * @param {object} data - Data untuk undangan baru.
     * @returns {Promise<object>}
     */
  async create(data) {
    throw new Error("Metode create belum diimplementasikan.");
  }

  /**
     * @description Mencari undangan berdasarkan token uniknya.
     * @param {string} token - Token undangan.
     * @returns {Promise<object|null>}
     */
  async findByToken(token) {
    throw new Error("Metode findByToken belum diimplementasikan.");
  }

  /**
     * [UPDATED] Mengganti 'updateStatus' menjadi 'update' yang lebih fleksibel.
     * Ini memungkinkan kita mengupdate 'usageLimit' dan 'status' secara bersamaan.
     * @param {number} invitationId - ID undangan.
     * @param {object} data - Object data yang ingin diupdate (misal: { status: 'used', usageLimit: 0 }).
     */
  async update(invitationId, data) {
    throw new Error("Metode update belum diimplementasikan.");
  }

}

export default GroupInvitationRepository;
