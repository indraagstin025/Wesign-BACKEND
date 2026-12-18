import express from "express";
import authMiddleware from "../middleware/authMiddleware.js";
import requireIdempotencyKey from "../middleware/requireIdempotencyKey.js";
import { uploadPdfForVerificationWithValidation } from "../middleware/uploadMiddleware.js";
import { verificationRateLimiter } from "../middleware/rateLimitMiddleware.js";

export default (signatureController) => {
    const router = express.Router();

    /**
     * @route   POST /api/signatures/personal
     * @desc    [PERSONAL] Menambahkan tanda tangan mandiri ke sebuah versi dokumen.
     * @access  Private
     *
     * Phase 4: header `Idempotency-Key` (atau `X-Idempotency-Key`) wajib
     *   diisi. Frontend membentuknya dari canonical hash payload signature
     *   (lihat docs/pdf-signing-worker-queue-implementation.md).
     */
    router.post(
        "/personal",
        authMiddleware,
        requireIdempotencyKey,
        signatureController.addPersonalSignature
    );

    // =================================================================
    //  👇 PUBLIC VERIFICATION ROUTES 👇
    //
    //  [BE-22] Endpoint publik (no auth) → di-protect rate limiter per IP
    //    untuk cegah brute force UUID acak yang setiap miss = 3× DB query
    //    worst case (BE-3 discovery mode). 30 req/menit cukup untuk UX
    //    normal (scan QR + PIN unlock + verify file < 30 req).
    // =================================================================

    /**
     * @route   GET /api/signatures/verify/:signatureId
     * @desc    Verifikasi detail tanda tangan dari ID uniknya (QR Code).
     * Jika dokumen dilindungi PIN, response akan berisi { isLocked: true }.
     * @access  Public
     */
    router.get(
        "/verify/:signatureId",
        verificationRateLimiter,
        signatureController.getSignatureVerification
    );

    /**
     * @route   POST /api/signatures/verify/:signatureId/unlock
     * @desc    [BARU] Membuka kunci dokumen menggunakan PIN (Access Code).
     * @access  Public
     */
    router.post(
        "/verify/:signatureId/unlock",
        verificationRateLimiter,
        signatureController.unlockSignatureVerification
    );

    /**
     * @route   POST /api/signatures/verify-file
     * @desc    Verifikasi integritas file PDF (Upload Manual).
     * @access  Public
     */
    router.post(
        "/verify-file",
        verificationRateLimiter,
        uploadPdfForVerificationWithValidation,
        signatureController.verifyUploadedSignature
    );

    return router;
};