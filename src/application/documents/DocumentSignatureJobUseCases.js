import CommonError from "../../errors/CommonError.js";
import { buildPayloadFingerprint } from "../../utils/idempotencyFingerprint.js";
import { isSigningJobEnabled } from "../../config/signingJobConfig.js";
import logger from "../../utils/logger.js";

export class DocumentSignatureJobUseCases {
  constructor({ signingJobService, signatureRepository } = {}) {
    this.signingJobService = signingJobService;
    this.signatureRepository = signatureRepository;
  }

  /**
   * Menentukan apakah operasi tanda tangan perlu dimasukkan ke antrean background job (D-11).
   * @returns {boolean}
   */
  shouldEnqueueJob() {
    return Boolean(this.signingJobService) && isSigningJobEnabled();
  }

  // Alias untuk kompatibilitas backward
  _shouldEnqueueJob() {
    return this.shouldEnqueueJob();
  }

  _buildPersonalFingerprintForRequest({ document, documentVersionId, signatures, options }) {
    return buildPayloadFingerprint({
      type: "personal",
      payload: {
        documentVersionId,
        signatures: Array.isArray(signatures) ? signatures : [],
        options: { auditTrailMode: options?.auditTrailMode || "embedded" },
      },
      scope: { documentId: document?.id || null },
    });
  }

  _assertFingerprintMatch(existing, incomingFingerprint) {
    if (!existing.payloadFingerprint || !incomingFingerprint) return;
    if (existing.payloadFingerprint !== incomingFingerprint) {
      throw CommonError.Conflict(
        "Idempotency-Key sudah pernah dipakai untuk payload yang berbeda. " +
          "Gunakan key baru untuk submit ulang.",
      );
    }
  }

  async resolveExistingPersonalSigningJob({ userId, document, documentVersionId, signatures, options, idempotencyKey }) {
    if (!idempotencyKey || !this.signingJobService?.findByIdempotencyKey) return null;

    const existing = await this.signingJobService.findByIdempotencyKey(userId, idempotencyKey);
    if (!existing) return null;

    if (
      existing.type !== "personal" ||
      String(existing.documentId || "") !== String(document.id || "")
    ) {
      throw CommonError.Conflict(
        "Idempotency-Key sudah pernah dipakai untuk request yang berbeda. " +
          "Gunakan key baru untuk submit ulang.",
      );
    }

    const incomingFingerprint = this._buildPersonalFingerprintForRequest({
      document,
      documentVersionId,
      signatures,
      options,
    });
    this._assertFingerprintMatch(existing, incomingFingerprint);

    return {
      jobId: existing.id,
      status: existing.status,
      reused: true,
      mode: "job",
    };
  }

  async enqueuePersonalSigningJob({
    userId,
    document,
    documentVersion,
    signaturesForPdf,
    firstSignatureId,
    verificationUrl,
    options,
    idempotencyKey,
  }) {
    if (!this.signingJobService) {
      throw CommonError.InternalServerError(
        "signingJobService tidak di-inject; tidak bisa enqueue personal signing job.",
      );
    }
    if (!idempotencyKey) {
      throw CommonError.BadRequest(
        "Header 'Idempotency-Key' wajib diisi untuk submit personal signing.",
      );
    }

    const slimSignatures = signaturesForPdf.map((sig) => ({
      id: sig.id,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber,
      positionX: sig.positionX,
      positionY: sig.positionY,
      width: sig.width,
      height: sig.height,
      method: sig.method || "canvas",
      category: sig.category || "signing",
      signerName: sig.signerName,
      signerEmail: sig.signerEmail,
      ipAddress: sig.ipAddress,
      signedAt: sig.signedAt,
      metadata: sig.metadata || null,
    }));

    const enqueueResult = await this.signingJobService.enqueueJob({
      type: "personal",
      userId,
      documentId: document.id,
      idempotencyKey,
      payloadJson: {
        documentVersionId: documentVersion.id,
        firstSignatureId,
        signatures: slimSignatures,
        options: {
          displayQrCode: options.displayQrCode,
          verificationUrl,
          auditTrailMode: options.auditTrailMode || "embedded",
        },
      },
    });

    return {
      jobId: enqueueResult.jobId,
      status: enqueueResult.status,
      reused: enqueueResult.reused,
      mode: "job",
    };
  }

  async cleanupPersonalSignatureRowsAfterJobRace(createdSignatures) {
    try {
      const createdIds = createdSignatures.map((s) => s.id);
      await this.signatureRepository.deleteManyByIds(createdIds);
    } catch (cleanupErr) {
      logger.warn(
        `[DocumentSignatureJobUseCases] cleanup signature orphan setelah race lose gagal: ${cleanupErr.message}`,
      );
    }
  }
}

export default DocumentSignatureJobUseCases;
