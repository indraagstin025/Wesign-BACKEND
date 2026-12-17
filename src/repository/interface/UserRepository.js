/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data UserRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class UserRepository {
  /**
     * @description Membuat pengguna baru. Menerjemahkan error P2002 dari Prisma.
     */
  async createUser(userData) {
    throw new Error("Metode createUser belum diimplementasikan.");
  }

  /**
     * @description Mencari satu pengguna berdasarkan ID.
     */
  async findById(id) {
    throw new Error("Metode findById belum diimplementasikan.");
  }

  /**
     * @description Mengambil banyak pengguna berdasarkan array ID.
     * Dipakai oleh NotificationService untuk batch fetch signer data.
     * @param {object} query - Prisma-style query object { where, select }
     * @returns {Promise<object[]>}
     */
  async findMany(query = {}) {
    throw new Error("Metode findMany belum diimplementasikan.");
  }

  /**
     * @description Mengambil semua pengguna.
     */
  async findAll() {
    throw new Error("Metode findAll belum diimplementasikan.");
  }

  /**
     * @description Memperbarui data pengguna. Menerjemahkan error P2025 dari Prisma.
     */
  async update(id, userData) {
    throw new Error("Metode update belum diimplementasikan.");
  }

  /**
     * @description Menggabungkan satu key tour progress secara atomik dengan row lock.
     * Melempar UserError.TourProgressLimitReached bila jumlah key melebihi batas.
     * @param {string} userId
     * @param {string} tourKey
     * @param {number} maxKeys
     * @returns {Promise<object|null>} Progress terbaru atau null bila user tidak ada.
     */
  async mergeTourProgress(userId, tourKey, maxKeys) {
    throw new Error("Metode mergeTourProgress belum diimplementasikan.");
  }

  /**
     * @description Membuat foto profil baru sekaligus mengaktifkannya dalam satu transaksi.
     * @param {string} userId
     * @param {object} pictureData - { url, hash }
     * @param {object} profileUpdates - Field profil yang ikut diperbarui.
     */
  async createProfilePictureAndActivate(userId, pictureData, profileUpdates = {}) {
    throw new Error("Metode createProfilePictureAndActivate belum diimplementasikan.");
  }

  /**
     * @description Mengaktifkan foto lama milik user dan memperbarui profil dalam satu transaksi.
     * @param {string} userId
     * @param {string} pictureId
     * @param {object} profileUpdates
     */
  async selectProfilePictureForUser(userId, pictureId, profileUpdates = {}) {
    throw new Error("Metode selectProfilePictureForUser belum diimplementasikan.");
  }

  /**
     * @description Menghapus foto profil milik user secara transaksional.
     * @param {string} userId
     * @param {string} pictureId
     */
  async deleteProfilePictureForUser(userId, pictureId) {
    throw new Error("Metode deleteProfilePictureForUser belum diimplementasikan.");
  }

  /**
     * @description Menyimpan data foto profil baru ke database.
     */
  async createProfilePicture(userId, pictureData) {
    throw new Error("Metode createProfilePicture belum diimplementasikan.");
  }

  /**
     * @description Mencari foto profil berdasarkan hash file.
     */
  async findProfilePictureByHash(userId, hash) {
    throw new Error("Metode findProfilePictureByHash belum diimplementasikan.");
  }

  /**
     * @description Mencari foto profil berdasarkan ID-nya.
     */
  async findProfilePictureById(userId, pictureId) {
    throw new Error("Metode findProfilePictureById belum diimplementasikan.");
  }

  /**
     * @description Menonaktifkan semua foto profil lain.
     */
  async deactivateOtherProfilePictures(userId, activePictureId) {
    throw new Error("Metode deactivateOtherProfilePictures belum diimplementasikan.");
  }

  /**
     * @description Mengaktifkan sebuah foto profil.
     */
  async setProfilePictureActive(pictureId) {
    throw new Error("Metode setProfilePictureActive belum diimplementasikan.");
  }

  /**
     * @description Mengambil semua riwayat foto profil pengguna.
     */
  async findAllProfilePictures(userId) {
    throw new Error("Metode findAllProfilePictures belum diimplementasikan.");
  }

  /**
     * @description Menghapus foto profil menggunakan transaksi.
     */
  async deletePictureInTransaction(userId, pictureId, isActive) {
    throw new Error("Metode deletePictureInTransaction belum diimplementasikan.");
  }

  /**
     * @description Menghapus foto profil (metode sederhana).
     */
  async deleteProfilePicture(userId, pictureId) {
    throw new Error("Metode deleteProfilePicture belum diimplementasikan.");
  }

  /**
     * @description Mengambil statistik penggunaan user untuk quota display.
     * @param {string} userId
     * @returns {Promise<Object>} Stats object dengan count owned groups dan personal docs
     */
  async getUserUsageStats(userId) {
    throw new Error("Metode getUserUsageStats belum diimplementasikan.");
  }

  async createUserReport(userId, { title, description }) {
    throw new Error("Metode createUserReport belum diimplementasikan.");
  }

}

export default UserRepository;
