import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import CommonError from "../errors/CommonError.js";

/**
 * Membuat instance Document Controller (Personal Documents).
 * 
 * @param {Object} documentService - Service utama untuk logika bisnis dokumen personal.
 * @param {Object} signatureRepository - Repository untuk data signature.
 * @param {Object} fileStorage - Service untuk menangani operasi file.
 * @param {Object} io - Socket.io instance untuk real-time update.
 * @returns {Object} Method controller untuk rute dokumen.
 */
export const createDocumentController = (documentService, signatureRepository, fileStorage, io) => {
  return {
    /**
     * Upload dokumen baru.
     */
    createDocument: asyncHandler(async (req, res) => {
      const { title, type } = req.body;
      const file = req.file;
      const userId = req.user?.id;

      const document = await documentService.createDocument(userId, file, title, type);

      return sendSuccess(res, "Dokumen berhasil diunggah.", document, 201);
    }),

    /**
     * Mengambil daftar semua dokumen milik pengguna (Personal).
     */
    getAllDocuments: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const search = req.query.search || "";
      const page = parseInt(req.query.page, 10) || 1;
      const limit = parseInt(req.query.limit, 10) || 10;
      const status = req.query.status || "";

      const result = await documentService.getAllDocuments(userId, search, page, limit, status);

      return sendSuccess(res, "Daftar dokumen berhasil diambil.", result.data, 200, result.meta);
    }),

    /**
     * Mengambil detail satu dokumen.
     */
    getDocumentById: asyncHandler(async (req, res) => {
      const { id: documentId } = req.params;
      const userId = req.user?.id;

      const document = await documentService.getDocumentById(documentId, userId);

      return sendSuccess(res, "Detail dokumen berhasil diambil.", document);
    }),

    /**
     * Update metadata dokumen (Judul).
     */
    updateDocument: asyncHandler(async (req, res) => {
      const { id: documentId } = req.params;
      const userId = req.user?.id;
      const updates = req.body;

      const updatedDocument = await documentService.updateDocument(documentId, userId, updates);

      return sendSuccess(res, "Dokumen berhasil diperbarui.", updatedDocument);
    }),

    /**
     * Menghapus dokumen.
     */
    deleteDocument: asyncHandler(async (req, res) => {
      const { id: documentId } = req.params;
      const userId = req.user?.id;

      await documentService.deleteDocument(documentId, userId);

      return sendSuccess(res, "Dokumen dan riwayatnya berhasil dihapus.");
    }),

    /**
     * Riwayat versi dokumen.
     */
    getDocumentHistory: asyncHandler(async (req, res) => {
      const { documentId } = req.params;
      const userId = req.user?.id;

      const history = await documentService.getDocumentHistory(documentId, userId);

      return sendSuccess(res, "Riwayat versi berhasil diambil.", history);
    }),

    /**
     * Rollback ke versi lama.
     */
    useOldVersion: asyncHandler(async (req, res) => {
      const { documentId, versionId } = req.params;
      const userId = req.user?.id;

      if (!documentId || !versionId) {
        throw CommonError.BadRequest("ID Dokumen dan ID Versi wajib diisi.");
      }

      const updatedDocument = await documentService.useOldVersion(documentId, versionId, userId);

      // Socket Emission jika dokumen adalah bagian dari grup (Fallback logic)
      if (updatedDocument.groupId && io) {
        io.to(`group_${updatedDocument.groupId}`).emit("group_document_update", {
          action: "rollback_version",
          documentId: updatedDocument.id,
          message: `Dokumen dikembalikan ke versi V1 oleh ${req.user?.name || "User"}.`,
          actorId: userId,
        });
      }

      return sendSuccess(res, "Versi dokumen berhasil dipulihkan.", updatedDocument);
    }),

    /**
     * Menghapus versi spesifik.
     */
    deleteVersion: asyncHandler(async (req, res) => {
      const { documentId, versionId } = req.params;
      const userId = req.user?.id;

      await documentService.deleteVersion(documentId, versionId, userId);

      return sendSuccess(res, "Versi dokumen berhasil dihapus.");
    }),

    /**
     * Mendapatkan URL file aktif (View/Download).
     */
    getDocumentFile: asyncHandler(async (req, res) => {
      const { documentId } = req.params;
      const userId = req.user?.id;
      const isDownload = req.query.purpose === "download";

      const signedUrl = await documentService.getDocumentFileUrl(documentId, userId, isDownload);
      return sendSuccess(res, isDownload ? "File siap diunduh." : "File siap ditampilkan.", {
        url: signedUrl,
        mode: isDownload ? "download" : "view",
      });
    }),

    /**
     * Mendapatkan URL file versi spesifik.
     */
    getVersionFile: asyncHandler(async (req, res) => {
      const { documentId, versionId } = req.params;
      const userId = req.user?.id;
      const isDownload = true;

      const signedUrl = await documentService.getVersionFileUrl(documentId, versionId, userId, isDownload);
      return sendSuccess(res, "File versi siap diunduh.", {
        url: signedUrl,
        mode: "download",
      });
    }),

    /**
     * Analisis Konten AI.
     */
    analyzeDocument: asyncHandler(async (req, res) => {
      const { documentId } = req.params;
      const userId = req.user?.id;

      const fileUrl = await documentService.getDocumentFileUrl(documentId, userId);
      const documentData = await documentService.getDocumentById(documentId, userId);
      
      const analysisResult = await documentService.aiService.analyzeDocumentContent(
        fileUrl, 
        "url", 
        documentData.type
      );

      return sendSuccess(res, "Analisis AI selesai.", analysisResult);
    }),
  };
};
