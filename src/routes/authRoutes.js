import express from "express";
import { authValidation } from "../validators/authValidator.js";
import { validate } from "../middleware/validate.js";
import authMiddleware from "../middleware/authMiddleware.js";

export default (authController) => {
  const router = express.Router();

  /**
   * Rute Autentikasi Publik
   * Alur: Validasi Input -> Controller
   */
  router.post("/register", authValidation.register, validate, authController.register);

  router.post("/login", authValidation.login, validate, authController.login);

  router.post("/forgot-password", authValidation.forgotPassword, validate, authController.forgotPassword);

  router.post("/reset-password", authValidation.resetPassword, validate, authController.resetPassword);

  /**
   * Rute Autentikasi Privat (Memerlukan Token)
   * Alur: Cek Token -> Controller
   */
  router.get("/me", authMiddleware, authController.me);
  router.post("/logout", authMiddleware, authController.logout);

  /**
   * Rute Google OAuth Callback
   * Alur: Frontend kirim token -> Controller sync user ke DB lokal
   */
  router.post("/google/callback", authController.googleCallback);

  return router;
};
