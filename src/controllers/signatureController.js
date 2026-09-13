import asyncHandler from "../utils/asyncHandler.js";
import SignatureError from "../errors/SignatureError.js";
import CommonError from "../errors/CommonError.js";
import { sendSuccess } from "../utils/responseHelper.js";
import { getRealIpAddress } from "../utils/requestHelper.js";
import { getClient, isReady } from "../lib/cache.js";

export const createSignatureController = (signatureService, verificationService) => {
  return {
    /**
     * @description [PERSONAL] Menambahkan tanda tangan digital ke dokumen secara mandiri.
     *
     * [BE-21] Endpoint mendukung dua shape body:
     *   1. **Preferred (array)**: `{ signatures: [{ documentVersionId, method, ... }, ...], auditTrailMode? }`
     *   2. **Legacy (single object)**: `{ documentVersionId, method, ..., auditTrailMode? }` — di-wrap jadi array.
     *
     *   Caller frontend disarankan selalu pakai array shape supaya konsisten
     *   dengan service multi-signer behavior. Legacy single-object tetap
     *   didukung untuk back-compat dengan integrator lama; kandidat dihapus
     *   setelah audit pemakaian frontend menyatakan tidak ada lagi caller.
     */
    addPersonalSignature: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) {
        throw CommonError.Unauthorized("User ID tidak terdeteksi.");
      }

      // Normalisasi body shape ke array (lihat JSDoc di atas).
      let signaturesToProcess = [];
      if (req.body.signatures && Array.isArray(req.body.signatures)) {
        signaturesToProcess = req.body.signatures;
      } else if (req.body.documentVersionId) {
        // [BE-21] Legacy fallback — pertahankan untuk back-compat. Hanya sekali
        //   alokasi object dari destructuring spesifik whitelist field.
        const {
          documentVersionId,
          method,
          signatureImageUrl,
          positionX,
          positionY,
          pageNumber,
          width,
          height,
          displayQrCode,
        } = req.body;
        signaturesToProcess.push({
          documentVersionId,
          method,
          signatureImageUrl,
          positionX,
          positionY,
          pageNumber,
          width,
          height,
          displayQrCode,
        });
      }

      if (signaturesToProcess.length === 0) {
        throw CommonError.BadRequest("Data tanda tangan tidak ditemukan.");
      }

      const documentVersionId = signaturesToProcess[0].documentVersionId;
      const displayQrCode = signaturesToProcess[0].displayQrCode ?? true;
      const auditTrailMode = req.body.auditTrailMode || "embedded";

      const auditData = {
        ipAddress: getRealIpAddress(req),
        userAgent: req.headers["user-agent"],
      };

      const result = await signatureService.addPersonalSignature(
        userId,
        documentVersionId,
        signaturesToProcess,
        auditData,
        { displayQrCode, auditTrailMode },
        req,
        { idempotencyKey: req.idempotencyKey || null },
      );

      // Phase 4: kalau service mengembalikan job mode, status 202 Accepted
      // supaya frontend tahu ini async dan harus polling.
      if (result?.mode === "job") {
        return res.status(202).json({
          status: "success",
          message: "Permintaan tanda tangan diterima dan sedang diproses.",
          data: {
            jobId: result.jobId,
            status: result.status,
            reused: !!result.reused,
            mode: "job",
          },
        });
      }

      return sendSuccess(res, "Dokumen berhasil ditandatangani.", result);
    }),

    /**
     * @description [PUBLIC] Verifikasi tanda tangan dengan QR Code scanning.
     */
    getSignatureVerification: asyncHandler(async (req, res) => {
      const { signatureId } = req.params;
      
      // Centralized Discovery Mode
      const verificationDetails = await verificationService.searchVerificationDetails(signatureId);

      if (!verificationDetails) {
        throw SignatureError.NotFound(signatureId);
      }

      if (verificationDetails.isLocked) {
        return sendSuccess(res, verificationDetails.message || "Dokumen dilindungi kode akses.", {
          isLocked: true,
          signatureId: signatureId,
          documentTitle: verificationDetails.documentTitle,
          type: verificationDetails.type,
          lockedUntil: verificationDetails.lockedUntil,
        });
      }

      return sendSuccess(res, "QR Code terdaftar.", {
          requireUpload: true,
          isLocked: false,
          signatureId: signatureId,
          documentTitle: verificationDetails.documentTitle,
          verificationStatus: verificationDetails.verificationStatus,
      });
    }),

    /**
     * @description [PUBLIC] Membuka kunci dokumen dengan PIN/Access Code.
     */
    unlockSignatureVerification: asyncHandler(async (req, res) => {
      const { signatureId } = req.params;
      const { accessCode } = req.body;

      if (!accessCode) {
        throw CommonError.BadRequest("Kode Akses (PIN) wajib diisi.");
      }

      const client = isReady() ? getClient() : null;
      const pinFailKey = `sig:pin_fails:${signatureId}`;

      // [DEFENSE] Cek lockout percobaan PIN salah
      if (client) {
        try {
          const fails = await client.get(pinFailKey);
          if (fails && parseInt(fails, 10) >= 5) {
            const ttl = await client.ttl(pinFailKey);
            const waitMinutes = Math.max(1, Math.ceil(ttl / 60));
            return res.status(429).json({
              status: "fail",
              code: "PIN_ATTEMPTS_EXCEEDED",
              message: `Terlalu banyak percobaan PIN salah. Dokumen dikunci sementara selama ${waitMinutes} menit demi keamanan.`,
            });
          }
        } catch { /* non-fatal fallback */ }
      }

      const verificationResult = await verificationService.searchUnlock(signatureId, accessCode);

      if (!verificationResult) {
        if (client) {
          try {
            const fails = await client.incr(pinFailKey);
            if (fails === 1) await client.expire(pinFailKey, 15 * 60);
          } catch { /* non-fatal */ }
        }
        return res.status(401).json({
          status: "fail",
          message: "Kode Akses salah atau Dokumen tidak ditemukan.",
        });
      }

      // PIN benar -> reset counter kegagalan
      if (client) {
        try {
          await client.del(pinFailKey);
        } catch { /* non-fatal */ }
      }

      return sendSuccess(res, "Akses diberikan.", {
        ...verificationResult,
        isLocked: false,
        requireUpload: true,
      });
    }),

    /**
     * @description [PUBLIC] Verifikasi file PDF manual dengan hash comparison.
     */
    verifyUploadedSignature: asyncHandler(async (req, res) => {
      const { signatureId, accessCode } = req.body;
      const uploadedFileBuffer = req.file?.buffer;

      if (!signatureId) throw CommonError.BadRequest("ID tanda tangan wajib diberikan.");
      if (!uploadedFileBuffer) throw CommonError.BadRequest("File PDF wajib diunggah.");

      const verificationDetails = await verificationService.searchVerifyFile(signatureId, uploadedFileBuffer, accessCode);

      if (!verificationDetails) {
        throw SignatureError.NotFound(signatureId);
      }

      if (verificationDetails.isLocked) {
        return sendSuccess(res, "Dokumen terkunci PIN.", verificationDetails);
      }

      const isValid = verificationDetails.isValid || verificationDetails.isHashMatch;

      if (!isValid) {
        return sendSuccess(res, "Dokumen berbeda dengan arsip sistem.", {
            isValid: false,
            verificationStatus: "INVALID (Hash Mismatch)",
            documentTitle: verificationDetails.documentTitle,
        });
      }

      return sendSuccess(res, "Verifikasi Berhasil.", verificationDetails);
    }),
  };
};
