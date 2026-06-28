import AuthError from "../errors/AuthError.js";
import CommonError from "../errors/CommonError.js";
import { validatePasswordStrength } from "../utils/validationUtils.js";
import { invalidateAuthUserCache } from "../middleware/authMiddleware.js";
import { invalidateUserTokens } from "../middleware/csrfMiddleware.js";

// Email validation regex
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
    if (!email || !EMAIL_REGEX.test(email)) {
      throw AuthError.InvalidCredentials("Format email tidak valid.");
    }
    validatePasswordStrength(password);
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
   *
   * [BE-15] Best-effort invalidate auth cache + CSRF tokens user supaya:
   *   - Login berikutnya fetch fresh dari DB (mis. status user berubah saat session aktif)
   *   - Semua CSRF token yang masih valid untuk user ini di-revoke (security)
   *   Errors di-swallow karena logout tidak boleh gagal hanya karena cache layer.
   */
  async logoutUser(userId, refreshToken) {
    // [PERF] DB revoke + Redis cleanup parallel — independent operations.
    // DB revoke: mark refresh token as revoked in Postgres.
    // Redis: invalidate auth cache + CSRF tokens.
    // Best-effort: logout harus tetap sukses walau salah satu gagal.
    const [result] = await Promise.all([
      this.authRepository.logoutUser(userId, refreshToken),
      Promise.all([
        invalidateAuthUserCache(userId),
        invalidateUserTokens(userId),
      ]).catch((err) => {
        console.warn(`[authService.logout] cache invalidation failed: ${err.message}`);
      }),
    ]);

    return result;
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

    validatePasswordStrength(newPassword);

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
