import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import CommonError from "../errors/CommonError.js";
import { DOCUMENT_FILE_MODE } from "../config/constants.js";
import { assertUuid, parsePagination } from "../utils/validationUtils.js";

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
export const createDocumentController = (documentService /* , _signatureRepository, _fileStorage, _io */) => {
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

      // [FIX #54] Validasi eksplisit di controller — sebelumnya bila
      // `req.file` undefined (mis. multer middleware tidak attach karena
      // mime/size limit), service crash 500. Sekarang 400 jelas.
      if (!file) {
        throw CommonError.BadRequest("File dokumen wajib diunggah (field 'documentFile').");
      }
      if (typeof title !== "string" || title.trim().length === 0) {
        throw CommonError.BadRequest("Judul dokumen wajib diisi.");
      }

      const document = await documentService.createDocument(userId, file, title.trim(), type);

      return sendSuccess(res, "Dokumen berhasil diunggah.", document, 201);
    }),

    /**
     * Mengambil daftar semua dokumen milik pengguna (Personal).
     */
    getAllDocuments: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const search = typeof req.query.search === "string" ? req.query.search : "";
      const status = typeof req.query.status === "string" ? req.query.status : "";
      // [FIX #58] Sanitasi page/limit (negative, NaN, terlalu besar).
      const { page, limit } = parsePagination(req.query);

      const result = await documentService.getAllDocuments(userId, search, page, limit, status);

      return sendSuccess(res, "Daftar dokumen berhasil diambil.", result.data, 200, result.meta);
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

      // [FIX #56] Whitelist field di controller (defense-in-depth).
      // Service juga sudah whitelist, namun pencegahan ganda di sini
      // membuat intent eksplisit dan menolak payload `req.body` mentah.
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

      await documentService.deleteDocument(documentId, userId);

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

      // [FIX #49] Pass `req` untuk audit log (IP/UserAgent).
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

      await documentService.deleteVersion(documentId, versionId, userId);

      return sendSuccess(res, "Versi dokumen berhasil dihapus.");
    }),

    /**
     * Mendapatkan URL file aktif (View/Download).
     */
    getDocumentFile: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;
      // [FIX #62] Magic string -> konstanta.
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
      // [FIX #59] Honor `?purpose=download` (sebelumnya isDownload=true selalu,
      // membuat versi tidak bisa di-view inline).
      const isDownload = req.query.purpose === DOCUMENT_FILE_MODE.DOWNLOAD;

      const signedUrl = await documentService.getVersionFileUrl(documentId, versionId, userId, isDownload);
      return sendSuccess(res, isDownload ? "File versi siap diunduh." : "File versi siap ditampilkan.", {
        url: signedUrl,
        mode: isDownload ? DOCUMENT_FILE_MODE.DOWNLOAD : DOCUMENT_FILE_MODE.VIEW,
      });
    }),

    /**
     * Analisis Konten AI.
     *
     * [FIX #55] Sebelumnya controller memanggil `documentService.aiService`
     * langsung (encapsulation leak) + 2x roundtrip auth (getDocumentFileUrl +
     * getDocumentById). Sekarang konsolidasi via `documentService.analyzeDocument`.
     */
    analyzeDocument: asyncHandler(async (req, res) => {
      const documentId = pickDocumentId(req.params);
      assertUuid(documentId, "documentId");
      const userId = req.user?.id;

      const analysisResult = await documentService.analyzeDocument(documentId, userId);

      return sendSuccess(res, "Analisis AI selesai.", analysisResult);
    }),
  };
};
