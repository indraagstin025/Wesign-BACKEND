// File: routes/historyRoutes.js
import express from "express";
import { query } from "express-validator";
import authMiddleware from "../middleware/authMiddleware.js";
import { validate } from "../middleware/validate.js";

/**
 * Membuat router untuk endpoint terkait History.
 * @param {object} historyController
 */
export const createHistoryRoutes = (historyController) => {
  const router = express.Router();

  const validateHistoryQuery = [
    query("page")
      .optional()
      .isInt({ min: 1 })
      .withMessage("Parameter 'page' harus berupa bilangan bulat minimal 1."),
    query("limit")
      .optional()
      .isInt({ min: 1, max: 200 })
      .withMessage("Parameter 'limit' harus antara 1 dan 200."),
    validate,
  ];

  /**
   * @route   GET /api/history
   * @desc    Mengambil daftar riwayat tanda tangan user.
   * @access  Private
   */
  router.get("/", authMiddleware, validateHistoryQuery, historyController.getMyHistory);

  return router;
};
