import express from "express";
import { authValidation } from "../validators/authValidator.js";
import { validate } from "../middleware/validate.js";
import authMiddleware from "../middleware/authMiddleware.js";
import { authRateLimiter, refreshTokenRateLimiter } from "../middleware/rateLimitMiddleware.js";

export default (authController) => {
  const router = express.Router();

  /**
   * Rute Autentikasi Publik
   * Alur: Rate Limit -> Validasi Input -> Controller
   */
  router.post("/register", authRateLimiter, authValidation.register, validate, authController.register);

  router.post("/login", authRateLimiter, authValidation.login, validate, authController.login);

  router.post("/forgot-password", authRateLimiter, authValidation.forgotPassword, validate, authController.forgotPassword);

  router.post("/reset-password", authRateLimiter, authValidation.resetPassword, validate, authController.resetPassword);

  router.post("/verify-email", authRateLimiter, authController.verifyEmail);

  /**
   * Rute Google OAuth 2.0 (SSO) Publik
   * Alur: Rate Limit -> Controller (Set Anti-CSRF Cookie & Redirect ke Google)
   */
  router.get("/google", authRateLimiter, authController.googleAuth);
  router.get("/google/callback", authRateLimiter, authController.googleCallback);

  /**
   * Rute Semi-Publik (Tidak memerlukan Access Token, hanya Refresh Token di body)
   * Alur: Rate Limit -> Controller
   * PENTING: Endpoint ini TIDAK menggunakan authMiddleware karena
   * tujuan refresh token adalah mendapatkan access token BARU ketika yang lama sudah expired.
   */
  router.post("/refresh-token", refreshTokenRateLimiter, authController.refreshToken);

  /**
   * Rute Autentikasi Privat (Memerlukan Access Token)
   * Alur: Cek Token -> Controller
   */
  router.get("/me", authMiddleware, authController.me);
  router.post("/logout", authMiddleware, authController.logout);

  return router;
};
