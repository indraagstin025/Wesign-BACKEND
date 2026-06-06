import express from "express";
import authMiddleware from "../middleware/authMiddleware.js";
import requireIdempotencyKey from "../middleware/requireIdempotencyKey.js";

export const createGroupSignatureRoutes = (groupSignatureController) => {
    const router = express.Router();

    // =================================================================
    //  👇 REALTIME DRAFT & DRAG-AND-DROP (GROUP) 👇
    // =================================================================

    /**
     * @route   POST /api/group-signatures/draft/:documentId
     * @desc    Simpan Draft Tanda Tangan Group (Saat Drop Awal).
     * @access  Private
     */
    router.post(
        "/draft/:documentId",
        authMiddleware,
        groupSignatureController.saveDraft
    );

    /**
     * @route   PATCH /api/group-signatures/:signatureId/position
     * @desc    Update posisi & ukuran tanda tangan (Saat Drag/Resize).
     * @access  Private
     */
    router.patch(
        "/:signatureId/position",
        authMiddleware,
        groupSignatureController.updateDraftPosition
    );

    /**
     * @route   DELETE /api/group-signatures/:signatureId
     * @desc    Hapus draft tanda tangan group.
     * @access  Private
     */
    router.delete(
        "/:signatureId",
        authMiddleware,
        groupSignatureController.deleteDraft
    );

    // =================================================================
    //  👇 GROUP SIGNING ACTIONS 👇
    // =================================================================

    /**
     * @route   POST /api/group-signatures/:documentId/sign
     * @desc    [USER] Melakukan tanda tangan (Mengubah status Draft -> Final).
     * @access  Private
     */
    router.post(
        "/:documentId/sign",
        authMiddleware,
        groupSignatureController.signDocument
    );

    /**
     * @route   POST /api/group-signatures/:documentId/reject
     * @desc    [USER] Menolak dokumen (Signer PENDING bisa reject).
     * @access  Private
     */
    router.post(
        "/:documentId/reject",
        authMiddleware,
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
        "/", // Menjadi base URL dari group-signatures
        authMiddleware,
        requireIdempotencyKey,
        groupSignatureController.finalizeGroupDocument
    );

    return router;
};
