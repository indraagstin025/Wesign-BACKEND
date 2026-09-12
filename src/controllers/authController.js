import asyncHandler from "../utils/asyncHandler.js";
import { getFingerprint } from "../utils/requestUtils.js";
import { sendSuccess } from "../utils/responseHelper.js";
import AuthError from "../errors/AuthError.js";
import { generateCsrfToken } from "../middleware/csrfMiddleware.js";

/**
 * Controller untuk menangani endpoint autentikasi.
 * Menggunakan service layer untuk logika bisnis.
 */
export const createAuthController = (authService) => {
  return {
    /**
     * Endpoint untuk registrasi user baru.
     */
    register: asyncHandler(async (req, res) => {
      const { email, password, name, phoneNumber, address } = req.body;
      const additionalData = { name, phoneNumber, address };

      const newUser = await authService.registerUser(email, password, additionalData);

      return sendSuccess(
        res,
        "Registrasi berhasil. Silakan cek email Anda untuk memverifikasi akun.",
        {
          id: newUser.id,
          name: newUser.name,
          email: newUser.email,
        },
        201,
      );
    }),

    /**
     * Endpoint untuk login user.
     */
    login: asyncHandler(async (req, res) => {
      const { email, password } = req.body;
      const fingerprint = getFingerprint(req);

      const { session, user } = await authService.loginUser(email, password, fingerprint);

      return sendSuccess(res, "Login berhasil", {
        user,
        token: session.access_token,
        refresh_token: session.refresh_token,
        expires_in: session.expires_in,
      });
    }),

    /**
     * Endpoint untuk menukarkan refresh token.
     * Tidak memerlukan access token karena tujuannya adalah mendapatkan access token baru
     * ketika yang lama sudah expired. Validasi dilakukan via refresh token itu sendiri.
     */
    refreshToken: asyncHandler(async (req, res) => {
      const { refresh_token } = req.body;
      const fingerprint = getFingerprint(req);

      if (!refresh_token) {
        throw AuthError.InvalidToken("Refresh token tidak ditemukan dalam request body.");
      }

      const { session, user } = await authService.refreshToken(refresh_token, fingerprint);

      return sendSuccess(res, "Token berhasil diperbarui", {
        token: session.access_token,
        refresh_token: session.refresh_token,
        user,
      });
    }),

    /**
     * Endpoint untuk logout user.
     */
    logout: asyncHandler(async (req, res) => {
      const userId = req.user?.id; // Selalu gunakan user ID dari token yang sudah diverifikasi
      const refreshToken = req.body.refresh_token;

      if (!userId) {
        throw AuthError.MissingToken("User tidak terautentikasi.");
      }

      await authService.logoutUser(userId, refreshToken);

      return sendSuccess(res, "Anda telah berhasil Logout.");
    }),

    /**
     * Endpoint untuk permintaan reset password.
     */
    forgotPassword: asyncHandler(async (req, res) => {
      const { email } = req.body;
      const result = await authService.forgotPassword(email);
      return sendSuccess(res, result.message);
    }),

    /**
     * Endpoint untuk mengeksekusi reset password.
     */
    resetPassword: asyncHandler(async (req, res) => {
      const { token, newPassword } = req.body;
      const result = await authService.resetPassword(token, newPassword);
      return sendSuccess(res, result.message);
    }),

    /**
     * Endpoint untuk verifikasi email.
     */
    verifyEmail: asyncHandler(async (req, res) => {
      const { token } = req.body;
      console.log("[VERIFY-EMAIL] Received token:", token);
      const result = await authService.verifyEmail(token);
      return sendSuccess(res, result.message);
    }),

    /**
     * Endpoint untuk mendapatkan profile user yang sedang login (Session).
     * Juga generate dan return CSRF token untuk digunakan di POST/PUT/DELETE requests.
     * CSRF token HANYA di-generate di endpoint ini (bukan setiap request) untuk efisiensi.
     */
    me: asyncHandler(async (req, res) => {
      // [M-2] CSRF token bound ke userId — token user A tidak bisa dipakai user B.
      // [BE-13] generateCsrfToken sekarang async (Redis-backed).
      const csrfToken = await generateCsrfToken(req.user.id);
      return sendSuccess(res, "Data user berhasil diambil", {
        user: req.user,
        csrfToken: csrfToken,
      });
    }),
  };
};
