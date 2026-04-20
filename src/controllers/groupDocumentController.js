import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import GroupError from "../errors/GroupError.js";

/**
 * Controller untuk menangani operasional dokumen di dalam Grup.
 * Memisahkan logika dokumen dari manajemen keanggotaan grup.
 * 
 * @param {Object} groupDocumentService - Service khusus dokumen grup.
 * @param {Object} io - Socket.io instance untuk real-time update.
 * @returns {Object} Handler rute untuk dokumen grup.
 */
export const createGroupDocumentController = (groupDocumentService, io) => {
  /**
   * Helper internal untuk memvalidasi ID Grup.
   */
  const parseGroupId = (idParam) => {
    const groupId = parseInt(idParam, 10);
    if (isNaN(groupId)) throw GroupError.BadRequest("ID Grup harus berupa angka.");
    return groupId;
  };

  return {
    /**
     * Upload dokumen baru khusus untuk grup.
     */
    uploadGroupDocument: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const file = req.file;
      const { title, signerUserIds } = req.body;

      let parsedSigners = [];
      if (signerUserIds) {
        parsedSigners = typeof signerUserIds === "string" ? JSON.parse(signerUserIds) : signerUserIds;
        if (!Array.isArray(parsedSigners)) {
          parsedSigners = [];
        }
      }

      const newDoc = await groupDocumentService.createGroupDocument(userId, groupId, file, title, parsedSigners);

      return sendSuccess(res, "Dokumen grup berhasil diunggah.", newDoc, 201);
    }),

    /**
     * Memasukkan dokumen pribadi ke dalam grup.
     */
    assignDocumentToGroup: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const { documentId, signerUserIds } = req.body;

      // [FIX #4.4] Validasi documentId agar tidak ada stack trace yang bocor ke client
      if (!documentId) throw GroupError.BadRequest("documentId wajib diisi.");

      const updatedDocument = await groupDocumentService.assignDocumentToGroup(documentId, groupId, userId, signerUserIds);

      return sendSuccess(res, "Dokumen berhasil dimasukkan ke grup.", updatedDocument);
    }),

    /**
     * Melepaskan dokumen dari grup (Mengembalikan menjadi privat).
     */
    unassignDocumentFromGroup: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const { documentId } = req.params;
      const userId = req.user?.id;

      await groupDocumentService.unassignDocumentFromGroup(groupId, documentId, userId);

      return sendSuccess(res, "Dokumen berhasil dilepaskan dari grup.");
    }),

    /**
     * Update daftar penanda tangan dokumen grup.
     */
    updateDocumentSigners: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const { documentId } = req.params;
      const { signerUserIds } = req.body;
      const requestorId = req.user?.id;

      let parsedSigners = [];
      if (signerUserIds) {
        parsedSigners = typeof signerUserIds === "string" ? JSON.parse(signerUserIds) : signerUserIds;
        if (!Array.isArray(parsedSigners)) {
          parsedSigners = [];
        }
      }

      const updatedDocument = await groupDocumentService.updateGroupDocumentSigners(groupId, documentId, requestorId, parsedSigners);

      return sendSuccess(res, "Daftar penanda tangan diperbarui.", updatedDocument);
    }),

    /**
     * Menghapus dokumen grup secara permanen.
     */
    deleteGroupDocument: asyncHandler(async (req, res) => {
      const { documentId } = req.params;
      const userId = req.user?.id;

      await groupDocumentService.deleteGroupDocument(documentId, userId);

      return sendSuccess(res, "Dokumen grup berhasil dihapus.");
    }),

    /**
     * Finalisasi proses tanda tangan grup.
     */
    finalizeDocument: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const { documentId } = req.params;
      const requestorId = req.user?.id;

      // Memanggil logic finalisasi (pastikan method ini ada di service)
      const result = await groupDocumentService.finalizeGroupDocument(groupId, documentId, requestorId);

      return sendSuccess(res, "Dokumen berhasil difinalisasi.", {
        url: result.url,
        accessCode: result.accessCode,
        document: result.document,
      });
    }),
  };
};
