import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import CommonError from "../errors/CommonError.js";
import {
  DOCUMENT_FILE_MODE,
  USER_ALLOWED_DOCUMENT_TYPES,
} from "../config/constants.js";
import { assertUuid, parsePagination } from "../utils/validationUtils.js";
import {
  getIdempotencyKey,
  hashBuffer,
  hashIdempotencyPayload,
  runIdempotentRequest,
  withReplayMarker,
} from "../lib/idempotency.js";

/**
 * [FIX #56] Whitelist field yang boleh diubah lewat endpoint update.
 * Mencegah mass-assignment (mis. `userId`, `groupId`, `currentVersionId`,
 * `signedFileUrl`) — defense-in-depth karena service juga sudah whitelist.
 */
const ALLOWED_UPDATE_FIELDS = Object.freeze(["title", "type"]);

/**
 * Membuat instance Document Controller (Personal Documents).
 *
 * [FIX #60] Factory tidak lagi menerima `signatureRepository`/`fileStorage`
 *   yang sebelumnya diteruskan tapi tidak pernah dipakai (dead injection).
 * [FIX #57] `io` juga tidak lagi diperlukan — emit realtime sudah dipindah
 *   ke service (`documentService.useOldVersion`), pola sama dengan
 *   `groupDocumentService`. Param tetap diterima untuk back-compat tapi
 *   diabaikan; bisa dihapus saat call-site di-update.
 *
 * @param {Object} documentService - Service utama untuk logika bisnis dokumen personal.
 * @returns {Object} Method controller untuk rute dokumen.
 */
export const createDocumentController = (documentService) => {
  /**
   * [FIX #61] Routes file masih punya inkonsistensi `:id` vs `:documentId`
   * (top-level CRUD pakai `:id`; route bertingkat versi pakai `:documentId`).
   * Helper kecil ini menormalkan ke satu nama agar fix lebih luas tidak
   * memaksa migrasi route + breaking change client. Bila salah satu tidak ada,
   * kembalikan undefined sehingga `assertUuid` akan menolak.
   */
  const pickDocumentId = (params) => params.documentId ?? params.id;

  return {
    /**
     * Upload dokumen baru.
     */
    createDocument: asyncHandler(async (req, res) => {
      const { title, type } = req.body || {};
      const file = req.file;
      const userId = req.user?.id;

      if (!file) {
        throw CommonError.BadRequest("File dokumen wajib diunggah (field 'documentFile').");
      }
      if (typeof title !== "string" || title.trim().length === 0) {
        throw CommonError.BadRequest("Judul dokumen wajib diisi.");
      }

      const trimmedTitle = title.trim();
      const idempotencyKey = getIdempotencyKey(req);
      const fingerprint = hashIdempotencyPayload({
        userId,
        title: trimmedTitle,
        type: type || null,
        file: {
          name: file.originalname,
          size: file.size,
          mimeType: file.mimetype,
          hash: hashBuffer(file.buffer),
        },
      });

      const { data: document, replayed } = await runIdempotentRequest({
        key: idempotencyKey,
        scope: `documents:create:${userId}`,
        fingerprint,
        handler: () => documentService.createDocument(userId, file, trimmedTitle, type),
      });

      return sendSuccess(
        res,
        replayed ? "Dokumen sudah diproses sebelumnya." : "Dokumen berhasil diunggah.",
        withReplayMarker(document, replayed),
        replayed ? 200 : 201
      );
    }),

    /**
     * Mendapatkan Presigned PUT URL untuk upload langsung dokumen personal ke Backblaze B2.
     * @route POST /api/documents/presigned-url
     */
    getPresignedUploadUrl: asyncHandler(async (req, res) => {
      const { fileName, contentType } = req.body || {};
      const userId = req.user?.id;

      if (!fileName) {
        throw CommonError.BadRequest("Field 'fileName' wajib diisi.");
      }

      const ticket = await documentService.getPresignedUrl(userId, fileName, contentType);
      return sendSuccess(res, "Presigned upload URL berhasil dibuat.", ticket);
    }),

    /**
     * Konfirmasi upload langsung dokumen personal setelah berhasil diunggah ke Backblaze B2.
     * @route POST /api/documents/confirm
     */
    confirmDirectUpload: asyncHandler(async (req, res) => {
      const { filePath, title, type, hash } = req.body || {};
      const userId = req.user?.id;

      if (!filePath) {
        throw CommonError.BadRequest("Field 'filePath' wajib diisi.");
      }
      if (!title || typeof title !== "string" || title.trim().length === 0) {
        throw CommonError.BadRequest("Judul dokumen wajib diisi.");
      }

      const document = await documentService.confirmDirectUpload(userId, {
        filePath,
        title: title.trim(),
        type,
        hash,
      });

      return sendSuccess(res, "Dokumen berhasil disimpan.", document, 201);
    }),

    /**
     * Mengambil daftar semua dokumen milik pengguna (Personal).
     */
    getAllDocuments: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const search = typeof req.query.search === "string" ? req.query.search : "";
      const status = typeof req.query.status === "string" ? req.query.status : "";
      const { page, limit } = parsePagination(req.query);

      const result = await documentService.getAllDocuments(userId, search, page, limit, status);

      return sendSuccess(res, "Daftar dokumen berhasil diambil.", result.data, 200, result.meta);
    }),

    /**
     * Mengambil daftar tipe dokumen yang boleh dipilih user.
     */
    getDocumentTypes: asyncHandler(async (req, res) => {
      return sendSuccess(res, "Tipe dokumen berhasil diambil.", USER_ALLOWED_DOCUMENT_TYPES);
    }),

    /**
     * Mengambil detail satu dokumen.
     */
    getDocumentById: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;

      const document = await documentService.getDocumentById(documentId, userId);

      return sendSuccess(res, "Detail dokumen berhasil diambil.", document);
    }),

    /**
     * Update metadata dokumen (Judul/Tipe).
     */
    updateDocument: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;

      const rawUpdates = req.body || {};
      const updates = {};
      for (const key of ALLOWED_UPDATE_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(rawUpdates, key)) {
          updates[key] = rawUpdates[key];
        }
      }

      const updatedDocument = await documentService.updateDocument(documentId, userId, updates);

      return sendSuccess(res, "Dokumen berhasil diperbarui.", updatedDocument);
    }),

    /**
     * Menghapus dokumen.
     */
    deleteDocument: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;

      await documentService.deleteDocument(documentId, userId, req);

      return sendSuccess(res, "Dokumen dan riwayatnya berhasil dihapus.");
    }),

    /**
     * Riwayat versi dokumen.
     */
    getDocumentHistory: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;

      const history = await documentService.getDocumentHistory(documentId, userId);

      return sendSuccess(res, "Riwayat versi berhasil diambil.", history);
    }),

    /**
     * Rollback ke versi lama.
     *
     * [FIX #57] Emit socket dipindah ke service. Controller hanya orchestrate.
     */
    useOldVersion: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      const { versionId } = req.params;
      assertUuid(documentId, "documentId");
      assertUuid(versionId, "versionId");
      const userId = req.user?.id;

      const updatedDocument = await documentService.useOldVersion(documentId, versionId, userId, req);

      return sendSuccess(res, "Versi dokumen berhasil dipulihkan.", updatedDocument);
    }),

    /**
     * Menghapus versi spesifik.
     */
    deleteVersion: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      const { versionId } = req.params;
      assertUuid(documentId, "documentId");
      assertUuid(versionId, "versionId");
      const userId = req.user?.id;

      await documentService.deleteVersion(documentId, versionId, userId, req);

      return sendSuccess(res, "Versi dokumen berhasil dihapus.");
    }),

    /**
     * Mendapatkan URL file aktif (View/Download).
     */
    getDocumentFile: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;
      const isDownload = req.query.purpose === DOCUMENT_FILE_MODE.DOWNLOAD;

      const signedUrl = await documentService.getDocumentFileUrl(documentId, userId, isDownload);
      return sendSuccess(res, isDownload ? "File siap diunduh." : "File siap ditampilkan.", {
        url: signedUrl,
        mode: isDownload ? DOCUMENT_FILE_MODE.DOWNLOAD : DOCUMENT_FILE_MODE.VIEW,
      });
    }),

    /**
     * Mendapatkan URL file versi spesifik.
     */
    getVersionFile: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      const { versionId } = req.params;
      assertUuid(documentId, "documentId");
      assertUuid(versionId, "versionId");
      const userId = req.user?.id;
      const isDownload = req.query.purpose === DOCUMENT_FILE_MODE.DOWNLOAD;

      const signedUrl = await documentService.getVersionFileUrl(documentId, versionId, userId, isDownload);
      return sendSuccess(res, isDownload ? "File versi siap diunduh." : "File versi siap ditampilkan.", {
        url: signedUrl,
        mode: isDownload ? DOCUMENT_FILE_MODE.DOWNLOAD : DOCUMENT_FILE_MODE.VIEW,
      });
    }),

    // ── Trash (Soft Delete) — User Self-Service ───────────────────────────

    /**
     * @description Mengambil dokumen milik user yang sudah di-soft-delete.
     * @route GET /api/documents/trash
     */
    getMyTrash: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { page, limit } = parsePagination(req.query);

      const result = await documentService.getMyDeletedDocuments(userId, { page, limit });
      return sendSuccess(res, "Daftar dokumen terhapus berhasil diambil.", result);
    }),

    /**
     * @description Restore dokumen milik user dari trash.
     * @route POST /api/documents/trash/:documentId/restore
     */
    restoreMyDocument: asyncHandler(async (req, res) => {
      const { documentId } = req.params;
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;

      const restored = await documentService.restoreMyDocument(documentId, userId);
      return sendSuccess(res, "Dokumen berhasil di-restore.", restored);
    }),

    /**
     * @description Hapus permanen dokumen milik user dari trash.
     * @route DELETE /api/documents/trash/:documentId
     */
    hardDeleteMyDocument: asyncHandler(async (req, res) => {
      const { documentId } = req.params;
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;

      const result = await documentService.hardDeleteDocument(documentId, userId, req);
      return sendSuccess(res, "Dokumen berhasil dihapus permanen.", result);
    }),

    /**
     * @description Mengambil riwayat versi sebuah dokumen.
     * @route GET /api/documents/:documentId/versions
     */
    getDocumentHistory: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;

      const history = await documentService.getDocumentHistory(documentId, userId);
      return sendSuccess(res, "Riwayat dokumen berhasil diambil.", history);
    }),

    /**
     * @description Mendapatkan signed URL untuk dokumen PDF.
     * @route GET /api/documents/:documentId/file
     */
    getDocumentFile: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;
      const { mode, versionId } = req.query;

      const signedUrl = versionId 
        ? await documentService.getVersionFileUrl(documentId, versionId, userId, mode)
        : await documentService.getDocumentFileUrl(documentId, userId, mode);

      return sendSuccess(res, "File URL berhasil diambil.", { url: signedUrl });
    }),

    /**
     * @description Mendapatkan signed URL untuk audit trail PDF terpisah.
     * @route GET /api/documents/:documentId/audit-trail
     */
    getAuditTrail: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;

      const signedUrl = await documentService.getAuditTrailUrl(documentId, userId);
      return sendSuccess(res, "Audit trail URL berhasil diambil.", { url: signedUrl });
    }),
  };
};
