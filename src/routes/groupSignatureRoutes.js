import express from "express";
import { param, body } from "express-validator";
import authMiddleware from "../middleware/authMiddleware.js";
import requireIdempotencyKey from "../middleware/requireIdempotencyKey.js";
import { validate } from "../middleware/validate.js";

const validateDocumentId = param("documentId").isUUID().withMessage("ID Dokumen tidak valid (UUID).");
const validateSignatureId = param("signatureId").isUUID().withMessage("ID Signature tidak valid (UUID).");

export const createGroupSignatureRoutes = (groupSignatureController) => {
    const router = express.Router();

    router.use(authMiddleware);

    // =================================================================
    //  REALTIME DRAFT & DRAG-AND-DROP (GROUP)
    // =================================================================

    /**
     * @route   POST /api/group-signatures/draft/:documentId
     * @desc    Simpan Draft Tanda Tangan Group (Saat Drop Awal).
     * @access  Private
     */
    router.post(
        "/draft/:documentId",
        validateDocumentId,
        validate,
        groupSignatureController.saveDraft
    );

    /**
     * @route   PATCH /api/group-signatures/:signatureId/position
     * @desc    Update posisi & ukuran tanda tangan (Saat Drag/Resize).
     * @access  Private
     */
    router.patch(
        "/:signatureId/position",
        validateSignatureId,
        validate,
        groupSignatureController.updateDraftPosition
    );

    /**
     * @route   DELETE /api/group-signatures/:signatureId
     * @desc    Hapus draft tanda tangan group.
     * @access  Private
     */
    router.delete(
        "/:signatureId",
        validateSignatureId,
        validate,
        groupSignatureController.deleteDraft
    );

    // =================================================================
    //  GROUP SIGNING ACTIONS
    // =================================================================

    /**
     * @route   POST /api/group-signatures/:documentId/sign
     * @desc    [USER] Melakukan tanda tangan (Mengubah status Draft -> Final).
     * @access  Private
     */
    router.post(
        "/:documentId/sign",
        validateDocumentId,
        validate,
        groupSignatureController.signDocument
    );

    /**
     * @route   POST /api/group-signatures/:documentId/reject
     * @desc    [USER] Menolak dokumen (Signer PENDING bisa reject).
     * @access  Private
     */
    router.post(
        "/:documentId/reject",
        validateDocumentId,
        validate,
        groupSignatureController.rejectDocument
    );

    /**
     * @route   POST /api/group-signatures
     * @desc    [LEGACY ALIAS] Finalisasi tanda tangan grup.
     * Alias sementara untuk endpoint utama:
     * POST /api/groups/:groupId/documents/:documentId/finalize.
     * Tetap job-only dan tetap wajib Idempotency-Key.
     * @access  Private
     *
     * Phase 4: header `Idempotency-Key` (atau `X-Idempotency-Key`) wajib diisi.
     */
    router.post(
        "/",
        body("groupId").notEmpty().withMessage("Group ID wajib diisi."),
        body("documentId").isUUID().withMessage("Document ID tidak valid (UUID)."),
        validate,
        requireIdempotencyKey,
        groupSignatureController.finalizeGroupDocument
    );

    return router;
};