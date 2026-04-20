/**
 * @description Abstraksi untuk operasi autentikasi pengguna.
 * Implementasi bisa menggunakan Supabase, Firebase, dsb.
 */
class AuthRepository {
  /**
   * Mendaftarkan pengguna baru.
   * @abstract
   * @param {string} email - Email pengguna.
   * @param {string} password - Password pengguna.
   * @param {object} [additionalData] - Data tambahan seperti nama atau profil.
   * @returns {Promise<object>} Data pengguna yang berhasil terdaftar.
   * @throws {Error} Jika metode belum diimplementasikan.
   */
  async registerUser(email, password, additionalData) {
    throw new Error("Metode registerUser belum diimplementasikan.");
  }

  /**
   * Melakukan login pengguna.
   * @abstract
   * @param {string} email - Email pengguna.
   * @param {string} password - Password pengguna.
   * @returns {Promise<object>} Token autentikasi atau sesi pengguna.
   * @throws {Error} Jika metode belum diimplementasikan.
   */
  async loginUser(email, password) {
    throw new Error("Metode loginUser belum diimplementasikan.");
  }

  /**
   * Menukarkan refresh token lama dengan pasangan token baru (Access & Refresh).
   * @abstract
   * @param {string} token - Refresh token lama.
   * @param {object} fingerprint - Objek sidik jari perangkat {ip, userAgent}.
   * @returns {Promise<object>} Pasangan token baru dan data pengguna.
   */
  async refreshToken(token, fingerprint) {
    throw new Error("Metode refreshToken belum diimplementasikan.");
  }

  /**
   * Melakukan logout pengguna.
   * @abstract
   * @param {string} userId - ID Pengguna.
   * @param {string} [refreshToken] - Token refresh yang ingin dicabut.
   * @returns {Promise<void>} Konfirmasi logout berhasil.
   */
  async logoutUser(userId, refreshToken) {
    throw new Error("Metode logoutUser belum diimplementasikan.");
  }
}

export default AuthRepository;
