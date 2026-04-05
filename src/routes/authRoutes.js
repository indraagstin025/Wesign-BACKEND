import express from "express";
import { authValidation } from "../validators/authValidator.js";
import { validate } from "../middleware/validate.js";
import authMiddleware from "../middleware/authMiddleware.js";
import { authRateLimiter } from "../middleware/rateLimitMiddleware.js";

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

  /**
   * Rute Autentikasi Privat (Memerlukan Token)
   * Alur: Cek Token -> Controller
   */
  router.get("/me", authMiddleware, authController.me);
  router.post("/refresh-token", authController.refreshToken);
  router.post("/logout", authMiddleware, authController.logout);

  /**
   * Rute Google OAuth Callback
   * Alur: Frontend kirim token -> Controller sync user ke DB lokal
   */
  router.post("/google/callback", authController.googleCallback);

  return router;
};
