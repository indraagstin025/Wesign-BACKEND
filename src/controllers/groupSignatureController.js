import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import GroupError from "../errors/GroupError.js";

/**
 * Helper IP Address
 */
const getRealIpAddress = (req) => {
  const forwardedFor = req.headers["x-forwarded-for"];
  if (forwardedFor && typeof forwardedFor === "string") {
    return forwardedFor.split(",")[0].trim();
  }
  return req.ip || req.connection.remoteAddress;
};

export const createGroupSignatureController = (groupSignatureService, groupDocumentService, io) => {
  return {
    /**
     * @description User menandatangani dokumen grup (Draft -> Final)
     */
    signDocument: asyncHandler(async (req, res, next) => {
      const userId = req.user?.id;
      const documentId = req.params.documentId || req.body.documentId;

      const { id, signatureImageUrl, positionX, positionY, pageNumber, width, height, method } = req.body;

      if (!documentId) throw GroupError.BadRequest("documentId wajib diisi.");
      if (!signatureImageUrl) throw GroupError.BadRequest("Data gambar tanda tangan wajib diisi.");

      // [FIX #4.2] Validasi koordinat agar tidak ada nilai rusak yang masuk ke PDF
      if (positionX === undefined || positionX === null) throw GroupError.BadRequest("positionX wajib diisi.");
      if (positionY === undefined || positionY === null) throw GroupError.BadRequest("positionY wajib diisi.");
      if (!pageNumber || pageNumber < 1) throw GroupError.BadRequest("pageNumber harus ≥ 1.");
      if (width <= 0) throw GroupError.BadRequest("width harus lebih dari 0.");
      if (height <= 0) throw GroupError.BadRequest("height harus lebih dari 0.");

      const auditData = {
        ipAddress: getRealIpAddress(req),
        userAgent: req.headers["user-agent"],
      };

      const signatureData = {
        id,
        signatureImageUrl,
        positionX,
        positionY,
        pageNumber,
        width,
        height,
        method,
      };

      const result = await groupSignatureService.signDocument(userId, documentId, signatureData, auditData, req);
      
      return sendSuccess(res, result.message, {
        isComplete: result.isComplete,
        remainingSigners: result.remainingSigners,
        readyToFinalize: result.readyToFinalize,
      });
    }),

    /**
     * @description Simpan draft tanda tangan (drop awal sebelum finalisasi)
     */
    saveDraft: asyncHandler(async (req, res, next) => {
      const userId = req.user?.id;
      const { documentId } = req.params;

      const { id, signatureImageUrl, pageNumber, positionX, positionY, width, height, method } = req.body;

      if (!documentId) throw GroupError.BadRequest("Document ID wajib ada.");

      // [FIX #4.3] Pisahkan signatureData dari audit data.
      // ipAddress & userAgent tidak diperlukan untuk draft — service mengabaikannya.
      const signatureData = {
        id,
        signatureImageUrl,
        pageNumber,
        positionX,
        positionY,
        width,
        height,
        method,
      };

      const result = await groupSignatureService.saveDraft(userId, documentId, signatureData);
      return sendSuccess(res, "Draft tanda tangan tersimpan.", result, 201);
    }),

    /**
     * @description Update posisi draft tanda tangan saat di-drag atau di-resize
     */
    updateDraftPosition: asyncHandler(async (req, res, next) => {
      const userId = req.user?.id;
      const { signatureId } = req.params;
      const { positionX, positionY, width, height, pageNumber } = req.body;

      if (!signatureId) throw GroupError.BadRequest("Signature ID wajib ada.");

      const safeWidth = width && width > 0 ? width : undefined;
      const safeHeight = height && height > 0 ? height : undefined;

      const result = await groupSignatureService.updateDraftPosition(userId, signatureId, {
        positionX,
        positionY,
        width: safeWidth,
        height: safeHeight,
        pageNumber,
      });

      if (!result) {
        return sendSuccess(res, "Posisi diupdate (atau data tidak ditemukan).");
      }

      return sendSuccess(res, "Posisi tanda tangan diperbarui.", result);
    }),

    /**
     * @description Hapus draft tanda tangan
     */
    deleteDraft: asyncHandler(async (req, res, next) => {
      const userId = req.user?.id;
      const { signatureId } = req.params;

      if (!signatureId) throw GroupError.BadRequest("Signature ID wajib ada.");

      await groupSignatureService.deleteDraft(userId, signatureId);
      return sendSuccess(res, "Draft tanda tangan dihapus.");
    }),

    /**
     * @description Finalisasi dokumen grup setelah semua tanda tangan selesai
     */
    finalizeGroupDocument: asyncHandler(async (req, res, next) => {
      const adminId = req.user?.id;
      const { groupId, documentId } = req.body;

      if (!groupId || !documentId) {
        throw GroupError.BadRequest("Group ID dan Document ID wajib ada.");
      }

      const safeGroupId = parseInt(groupId);
      const result = await groupDocumentService.finalizeGroupDocument(safeGroupId, documentId, adminId);
      
      return sendSuccess(res, "Dokumen berhasil difinalisasi.", {
        url: result.url,
        accessCode: result.accessCode,
        document: result.document,
      });
    }),
  };
};
