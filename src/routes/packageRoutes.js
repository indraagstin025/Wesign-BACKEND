import express from "express";
import authMiddleware from "../middleware/authMiddleware.js";
import requireIdempotencyKey from "../middleware/requireIdempotencyKey.js";
import { uploadPackageDocumentsArray } from "../middleware/uploadMiddleware.js";
import { packageUploadRateLimiter } from "../middleware/rateLimitMiddleware.js";

/**
 * Membuat router untuk endpoint terkait Signing Package.
 * @param {object} packageController - Instance controller yang sudah di-inject service.
 * @returns {express.Router}
 */
export const createPackageRoutes = (packageController) => {
  const router = express.Router();

  /**
   * @route   POST /api/packages
   * @route   POST /api/packages
   * @desc    Membuat paket (amplop) baru dari beberapa dokumen yang BUKAN diunggah baru (legacy).
   * @access  Private
   */
  router.post("/", authMiddleware, packageController.createPackage);

  /**
   * @route   POST /api/packages/upload
   * @desc    Membuat paket baru dengan mengunggah beberapa dokumen sekaligus (legacy via Multer).
   * @access  Private
   */
  router.post("/upload", authMiddleware, packageUploadRateLimiter, uploadPackageDocumentsArray, packageController.uploadPackage);

  /**
   * @route   POST /api/packages/presigned-urls
   * @desc    Membuat batch presigned upload URLs (B2 HTTP PUT) untuk dokumen paket.
   * @access  Private
   */
 router.post("/presigned-urls", authMiddleware, packageUploadRateLimiter, packageController.getBatchPresignedUrls);
  /**
   * @route   POST /api/packages/confirm-upload
   * @desc    Konfirmasi paket dokumen setelah direct upload ke Backblaze B2.
   * @access  Private
   */
 router.post("/confirm-upload", authMiddleware, packageUploadRateLimiter, packageController.confirmPackageUpload);

  /**
   * @route   GET /api/packages
   * @desc    Get all packages.
   * @access  Private
   * IMPORTANT: Harus SEBELUM /:packageId agar tidak di-match sebagai parameter!
   */
  router.get("/", authMiddleware, packageController.getAllPackages);

  /**
   * @route   GET /api/packages/trash
   * @desc    Mengambil paket milik user yang sudah dihapus (soft delete).
   * @access  Private
   * IMPORTANT: Harus SEBELUM /:packageId agar tidak di-match sebagai parameter!
   */
  router.get("/trash", authMiddleware, packageController.getMyTrash);

  /**
   * @route   POST /api/packages/trash/:packageId/restore
   * @desc    Restore paket milik user dari trash.
   * @access  Private
   */
  router.post("/trash/:packageId/restore", authMiddleware, packageController.restoreMyPackage);

  /**
   * @route   DELETE /api/packages/trash/:packageId
   * @desc    Hard delete paket milik user dari trash.
   * @access  Private
   */
  router.delete("/trash/:packageId", authMiddleware, packageController.hardDeleteMyPackage);

  /**
   * @route   GET /api/packages/:packageId
   * @desc    Mengambil detail paket untuk wizard penandatanganan.
   * @access  Private
   */
  router.get("/:packageId", authMiddleware, packageController.getPackageDetails);

  /**
   * @route   GET /api/packages/:packageId/download-zip
   * @desc    Unduh semua dokumen paket yang sudah selesai sebagai ZIP.
   * @access  Private
   */
  router.get("/:packageId/download-zip", authMiddleware, packageController.downloadPackageZip);

  /**
   * @route   POST /api/packages/:packageId/sign
   * @desc    Menyelesaikan & menandatangani semua dokumen dalam paket.
   * @access  Private
   *
   * Phase 4: header `Idempotency-Key` (atau `X-Idempotency-Key`) wajib diisi.
   */
  router.post("/:packageId/sign", authMiddleware, requireIdempotencyKey, packageController.signPackage);

  /**
   * @route   PUT /api/packages/:packageId
   * @desc    Mengupdate title / label paket.
   * @access  Private
   */
  router.put("/:packageId", authMiddleware, packageController.updatePackage);

  /**
   * @route   DELETE /api/packages/:packageId
   * @desc    Menghapus paket berserta isinya.
   * @access  Private
   */
  router.delete("/:packageId", authMiddleware, packageController.deletePackage);

  return router;
};
