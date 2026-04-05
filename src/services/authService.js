import AuthError from "../errors/AuthError.js";
import CommonError from "../errors/CommonError.js";

/**
 * @class AuthService
 * @description Service untuk menangani logika bisnis autentikasi.
 */
export class AuthService {
  /**
   * @constructor
   * @param {import('../repositories/authRepository.js').AuthRepository} authRepository - Dependency repository autentikasi yang di-inject.
   * @throws {CommonError} Jika repository tidak disediakan.
   */
  constructor(authRepository) {
    if (!authRepository) {
      throw CommonError.InternalServerError("AuthRepository harus disediakan.");
    }
    this.authRepository = authRepository;
  }

  /**
   * @function registerUser
   * @description Registrasi user baru. Memvalidasi kekuatan password sebelum mendaftarkan.
   */
  async registerUser(email, password, additionalData) {
    if (!password || password.length < 8) {
      throw AuthError.PasswordTooWeak("Password minimal 8 karakter.");
    }
    if (!/[0-9]/.test(password)) {
      throw AuthError.PasswordTooWeak("Password harus mengandung minimal satu angka.");
    }
    if (!/[A-Z]/.test(password)) {
      throw AuthError.PasswordTooWeak("Password harus mengandung minimal satu huruf kapital.");
    }
    if (!/[a-z]/.test(password)) {
      throw AuthError.PasswordTooWeak("Password harus mengandung minimal satu huruf kecil.");
    }

    return this.authRepository.registerUser(email, password, additionalData);
  }

  /**
   * @function loginUser
   * @description Melakukan login user berdasarkan email dan password.
   */
  async loginUser(email, password, fingerprint) {
    return this.authRepository.loginUser(email, password, fingerprint);
  }

  /**
   * @function refreshToken
   * @description Menukarkan refresh token lama dengan yang baru.
   */
  async refreshToken(token, fingerprint) {
    if (!token) throw AuthError.InvalidToken("Refresh token tidak ditemukan.");
    return this.authRepository.refreshToken(token, fingerprint);
  }

  /**
   * @function logoutUser
   * @description Logout user dengan menghapus/invalidasi token.
   */
  async logoutUser(userId, refreshToken) {
    return this.authRepository.logoutUser(userId, refreshToken);
  }

  /**
   * @function forgotPassword
   * @description Meminta reset password dengan email.
   */
  async forgotPassword(email) {
    if (!email) {
      throw AuthError.UserNotFound("Email wajib diisi.");
    }
    return this.authRepository.forgotPassword(email);
  }

  /**
   * @function resetPassword
   * @description Reset password user menggunakan token JWT dari forgotPassword.
   */
  async resetPassword(token, newPassword) {
    if (!token) {
      throw AuthError.ResetPasswordInvalid("Token reset password tidak ditemukan.");
    }

    if (!newPassword || newPassword.length < 8) {
      throw AuthError.PasswordTooWeak("Password minimal 8 karakter.");
    }
    if (!/[0-9]/.test(newPassword)) {
      throw AuthError.PasswordTooWeak("Password harus mengandung minimal satu angka.");
    }
    if (!/[A-Z]/.test(newPassword)) {
      throw AuthError.PasswordTooWeak("Password harus mengandung minimal satu huruf kapital.");
    }
    if (!/[a-z]/.test(newPassword)) {
      throw AuthError.PasswordTooWeak("Password harus mengandung minimal satu huruf kecil.");
    }

    return this.authRepository.resetPassword(token, newPassword);
  }

  /**
   * [GOOGLE OAUTH] Handle Google OAuth callback.
   * @param {string} accessToken - Access token dari Supabase OAuth
   * @param {string} refreshToken - Refresh token dari Supabase OAuth
   * @returns {Object} Session dan user data
   */
  async handleGoogleCallback(accessToken, refreshToken) {
    if (!accessToken || !refreshToken) {
      throw AuthError.InvalidCredentials("Access token dan refresh token diperlukan.");
    }
    return this.authRepository.handleOAuthCallback(accessToken, refreshToken);
  }
}
