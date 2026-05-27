import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import { validateFiniteNumber } from "../utils/validationUtils.js";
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

      // [FIX #24] Validasi tipe numerik koordinat & dimensi.
      const safePositionX = validateFiniteNumber(positionX, "positionX", { min: 0 });
      const safePositionY = validateFiniteNumber(positionY, "positionY", { min: 0 });
      const safePageNumber = validateFiniteNumber(pageNumber, "pageNumber", { min: 1 });
      const safeWidth = validateFiniteNumber(width, "width", { min: 0, optional: true });
      const safeHeight = validateFiniteNumber(height, "height", { min: 0, optional: true });

      const auditData = {
        ipAddress: getRealIpAddress(req),
        userAgent: req.headers["user-agent"],
      };

      const signatureData = {
        id,
        signatureImageUrl,
        positionX: safePositionX,
        positionY: safePositionY,
        pageNumber: safePageNumber,
        width: safeWidth,
        height: safeHeight,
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

      // [FIX #24] Validasi tipe numerik untuk draft juga.
      const safePositionX = validateFiniteNumber(positionX, "positionX", { min: 0 });
      const safePositionY = validateFiniteNumber(positionY, "positionY", { min: 0 });
      const safePageNumber = validateFiniteNumber(pageNumber, "pageNumber", { min: 1 });
      const safeWidth = validateFiniteNumber(width, "width", { min: 0, optional: true });
      const safeHeight = validateFiniteNumber(height, "height", { min: 0, optional: true });

      const signatureData = {
        id,
        signatureImageUrl,
        pageNumber: safePageNumber,
        positionX: safePositionX,
        positionY: safePositionY,
        width: safeWidth,
        height: safeHeight,
        method,
        ipAddress: getRealIpAddress(req),
        userAgent: req.headers["user-agent"],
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

      // [FIX #24] Validasi tipe numerik. width/height/pageNumber opsional saat partial update.
      const safePositionX = validateFiniteNumber(positionX, "positionX", { min: 0, optional: true });
      const safePositionY = validateFiniteNumber(positionY, "positionY", { min: 0, optional: true });
      const safePageNumber = validateFiniteNumber(pageNumber, "pageNumber", { min: 1, optional: true });
      const safeWidth = validateFiniteNumber(width, "width", { min: 0, optional: true });
      const safeHeight = validateFiniteNumber(height, "height", { min: 0, optional: true });

      // [FIX #29] Service throw NotFound bila tidak ada; branch `if (!result)` adalah dead code.
      const result = await groupSignatureService.updateDraftPosition(userId, signatureId, {
        positionX: safePositionX,
        positionY: safePositionY,
        width: safeWidth,
        height: safeHeight,
        pageNumber: safePageNumber,
      });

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
      const result = await groupDocumentService.finalizeGroupDocument(safeGroupId, documentId, adminId, {
        idempotencyKey: req.idempotencyKey || null,
      });

      // Phase 4: kalau service return job mode, status 202 Accepted.
      if (result?.mode === "job") {
        return res.status(202).json({
          status: "success",
          message: "Permintaan finalisasi dokumen grup diterima dan sedang diproses.",
          data: {
            jobId: result.jobId,
            status: result.status,
            reused: !!result.reused,
            mode: "job",
          },
        });
      }

      return sendSuccess(res, "Dokumen berhasil difinalisasi.", {
        url: result.url,
        accessCode: result.accessCode,
        document: result.document,
      });
    }),

    /**
     * @description Signer menolak dokumen grup (reject)
     * @route POST /api/group-signatures/:documentId/reject
     */
    rejectDocument: asyncHandler(async (req, res, next) => {
      const userId = req.user?.id;
      const { documentId } = req.params;
      const { reason } = req.body;

      if (!documentId) throw GroupError.BadRequest("Document ID wajib ada.");

      const result = await groupSignatureService.rejectDocument(userId, documentId, reason || null);

      return sendSuccess(res, result.message, result);
    }),
  };
};
