import express from "express";
import { authValidation } from "../validators/authValidator.js";
import { validate } from "../middleware/validate.js";
import authMiddleware from "../middleware/authMiddleware.js";
import { authRateLimiter, refreshTokenRateLimiter } from "../middleware/rateLimitMiddleware.js";
import { requireTrustedOrigin } from "../middleware/csrfMiddleware.js";

export default (authController) => {
  const router = express.Router();

  // Tolak request lintas-origin yang tidak ada di allowlist. Ini adalah
  // lapisan tambahan di atas CSRF token untuk endpoint pre-auth.
  router.use(requireTrustedOrigin);

  /**
   * Rute Autentikasi Publik
   * Alur: Rate Limit -> Validasi Input -> Controller
   */
  router.post("/register", authRateLimiter, authValidation.register, validate, authController.register);

  router.post("/login", authRateLimiter, authValidation.login, validate, authController.login);

  router.post("/forgot-password", authRateLimiter, authValidation.forgotPassword, validate, authController.forgotPassword);

  router.post("/reset-password", authRateLimiter, authValidation.resetPassword, validate, authController.resetPassword);

  router.post("/verify-email", authRateLimiter, authValidation.verifyEmail, validate, authController.verifyEmail);

  router.post(
    "/resend-verification",
    authRateLimiter,
    authValidation.resendVerification,
    validate,
    authController.resendVerification,
  );

  /**
   * Rute Google OAuth 2.0 (SSO) Publik
   * Alur: Rate Limit -> Controller (Set Anti-CSRF Cookie & Redirect ke Google)
   */
  router.get("/google", authRateLimiter, authController.googleAuth);
  router.get("/google/callback", authRateLimiter, authController.googleCallback);

  /**
   * Rute Semi-Publik (Tidak memerlukan Access Token)
   * Alur: Rate Limit -> Controller
   * PENTING: Endpoint ini TIDAK menggunakan authMiddleware karena
   * tujuan refresh token adalah mendapatkan access token BARU ketika yang lama sudah expired.
   * Sumber utama: cookie HttpOnly wesign_refresh; body refresh_token hanya fallback kompatibilitas.
   */
  router.post("/refresh-token", refreshTokenRateLimiter, authController.refreshToken);

  /**
   * Rute Autentikasi Privat (Memerlukan Access Token)
   * Alur: Cek Token -> Controller
   *
   * Logout sengaja tidak memakai authMiddleware: access token bisa saja sudah
   * kedaluwarsa, tetapi refresh cookie masih ada dan harus tetap dicabut.
   * Endpoint ini dilindungi CSRF dan terutama membaca refresh token dari cookie
   * (fallback body dipertahankan untuk kompatibilitas klien lama).
   */
  router.get("/me", authMiddleware, authController.me);
  router.post("/logout", authController.logout);

  return router;
};
