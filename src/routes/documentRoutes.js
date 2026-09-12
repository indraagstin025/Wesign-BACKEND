// src/routes/documentRoutes.js
import express from "express";
import authMiddleware from "../middleware/authMiddleware.js";
import { uploadPersonalDocument } from "../middleware/uploadMiddleware.js";
import { documentUploadRateLimiter } from "../middleware/rateLimitMiddleware.js";

/**
 * @description Factory function yang membuat dan mengonfigurasi router Express untuk endpoint dokumen.
 * @param {object} documentController - Instance dari documentController yang berisi semua handler.
 * @returns {express.Router} Router Express yang sudah dikonfigurasi
 */
export default (documentController) => {
  const router = express.Router();

  /**
   * @route   POST /api/documents
   * @desc    Membuat dokumen baru dengan mengunggah file (Legacy Multer fallback).
   * @access  Private
   */
  router.post("/", authMiddleware, documentUploadRateLimiter, uploadPersonalDocument.single("documentFile"), documentController.createDocument);

  /**
   * @route   POST /api/documents/presigned-url
   * @desc    Mendapatkan Presigned PUT URL untuk upload langsung ke Backblaze B2.
   * @access  Private
   */
  router.post("/presigned-url", authMiddleware, documentUploadRateLimiter, documentController.getPresignedUploadUrl);

  /**
   * @route   POST /api/documents/confirm
   * @desc    Konfirmasi bahwa file telah berhasil diupload ke Backblaze B2 dan simpan ke database.
   * @access  Private
   */
  router.post("/confirm", authMiddleware, documentUploadRateLimiter, documentController.confirmDirectUpload);

  /**
   * @route   GET /api/documents
   * @desc    Mengambil daftar semua dokumen milik pengguna.
   * @access  Private
   */
  router.get("/", authMiddleware, documentController.getAllDocuments);

  /**
   * @route   GET /api/documents/types
   * @desc    Mengambil daftar tipe dokumen yang boleh dipilih user.
   * @access  Private
   */
  router.get("/types", authMiddleware, documentController.getDocumentTypes);

  /**
   * @route   GET /api/documents/trash
   * @desc    Mengambil dokumen milik user yang sudah dihapus (soft delete).
   * @access  Private
   */
  router.get("/trash", authMiddleware, documentController.getMyTrash);

  /**
   * @route   POST /api/documents/trash/:documentId/restore
   * @desc    Restore dokumen milik user dari trash.
   * @access  Private
   */
  router.post("/trash/:documentId/restore", authMiddleware, documentController.restoreMyDocument);

  /**
   * @route   DELETE /api/documents/trash/:documentId
   * @desc    Hapus permanen dokumen dari trash.
   * @access  Private
   */
  router.delete("/trash/:documentId", authMiddleware, documentController.hardDeleteMyDocument);

  /**
   * @route   GET /api/documents/:documentId/versions
   * @desc    Mengambil semua riwayat versi dari sebuah dokumen.
   * @access  Private
   */
  router.get("/:documentId/versions", authMiddleware, documentController.getDocumentHistory);

  /**
   * @route   GET /api/documents/:documentId/file
   * @desc    Menghasilkan signed URL untuk mengakses file dokumen private.
   * @access  Private
   */
  router.get("/:documentId/file", authMiddleware, documentController.getDocumentFile);

  /**
   * @route   GET /api/documents/:documentId/audit-trail
   * @desc    Menghasilkan signed URL untuk mengakses audit trail PDF terpisah.
   * @access  Private
   */
  router.get("/:documentId/audit-trail", authMiddleware, documentController.getAuditTrail);

  /**
   * @route   GET /api/documents/:id
   * @desc    Mengambil detail satu dokumen spesifik berdasarkan ID.
   * @access  Private
   */
  router.get("/:id", authMiddleware, documentController.getDocumentById);

  /**
   * @route   PUT /api/documents/:id
   * @desc    Memperbarui metadata dokumen (misalnya, judul). Tidak untuk upload file.
   * @access  Private
   */
  router.put("/:id", authMiddleware, documentController.updateDocument);

  /**
   * @route   DELETE /api/documents/:id
   * @desc    Menghapus dokumen dan semua versinya.
   * @access  Private
   */
  router.delete("/:id", authMiddleware, documentController.deleteDocument);

  /**
   * @route   POST /api/documents/:documentId/versions/:versionId/use
   * @desc    Menjadikan versi lama sebagai versi aktif (current version).
   * @access  Private
   */
  router.put("/:documentId/versions/:versionId/use", authMiddleware, documentController.useOldVersion);

  /**
   * @route   DELETE /api/documents/:documentId/versions/:versionId
   * @desc    Menghapus satu versi spesifik dari riwayat dokumen.
   * @access  Private
   */
  router.delete("/:documentId/versions/:versionId", authMiddleware, documentController.deleteVersion);

  /**
   * @route   GET /api/documents/:documentId/versions/:versionId/file
   * @desc    Menghasilkan signed URL untuk file dari versi SPESIFIK.
   * @access  Private
   */
  router.get("/:documentId/versions/:versionId/file", authMiddleware, documentController.getVersionFile);
  return router;
};
