import DocumentError from "../../errors/DocumentError.js";
import CommonError from "../../errors/CommonError.js";
import { DocumentStatus } from "../../config/documentConstants.js";
import { buildVerificationUrl } from "../../utils/urlHelper.js";
import { metrics } from "../../lib/networkReliabilityMetrics.js";
import logger from "../../utils/logger.js";

export class GroupDocumentFinalizationUseCases {
  constructor(context) {
    this.context = context;
  }

  async finalizeGroupDocument(groupId, documentId, userId, options = {}) {
    const ctx = this.context;
    const { auditTrailMode = "embedded", idempotencyKey = null, signingMode = null } = options;
    if (signingMode === "sync") {
      logger.warn("[GroupDocumentUseCases] signingMode=sync diabaikan; group finalize sekarang queue-only.");
    }

    const document = await ctx.documentRepository.findGroupDocumentById(documentId, groupId, {
      include: {
        currentVersion: true,
        group: {
          include: {
            admin: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });

    if (!document?.currentVersion) throw DocumentError.NotFound();

    await ctx.groupDocumentPolicy.assertCanFinalize(document, userId);

    if (document.status === DocumentStatus.COMPLETED) {
      const response = await this._buildAlreadyCompletedResponse({ document, documentId, groupId });
      await ctx._invalidateGroupDocumentMutationCache(groupId);
      return response;
    }

    const pendingCount = await ctx.groupDocumentSignerRepository.countPendingSigners(documentId);
    if (pendingCount > 0) {
      throw CommonError.BadRequest(`Masih ada ${pendingCount} orang yang belum tanda tangan.`);
    }

    const rejectedCount = await ctx.groupDocumentSignerRepository.countRejectedSigners(documentId);
    if (rejectedCount > 0) {
      throw CommonError.BadRequest(
        `Tidak bisa finalisasi — ada ${rejectedCount} penanda tangan yang menolak dokumen. Ganti atau hapus penanda tangan tersebut terlebih dahulu.`,
      );
    }

    const signaturesData = await ctx.groupSignatureRepository.findAllByVersionId(document.currentVersionId);
    const allSignatures = (signaturesData || []).filter(
      (signature) => signature.status === "SIGNED" || signature.status === "final"
    );

    if (!allSignatures?.length) throw CommonError.BadRequest("Tidak ada tanda tangan final untuk dibakar.");

    const finalSignatures = this._dedupeSignaturesBySigner(allSignatures);
    const signaturesPayload = finalSignatures.map((signature) => ({
      ...signature,
      signerName: signature.signer?.name || "Unknown",
      signerEmail: signature.signer?.email || "-",
    }));

    const enqueueResult = await this._enqueueGroupFinalizeJob({
      groupId,
      documentId,
      userId,
      documentVersionId: document.currentVersionId,
      signaturesPayload,
      firstSignatureId: allSignatures[0].id,
      verificationUrl: buildVerificationUrl(allSignatures[0].id),
      auditTrailMode,
      idempotencyKey,
    });
    await ctx._invalidateGroupDocumentMutationCache(groupId);
    return enqueueResult;
  }

  async _buildAlreadyCompletedResponse({ document, documentId, groupId }) {
    const ctx = this.context;
    const accessCode = await ctx.groupSignatureRepository.findFinalAccessCodeByDocumentId?.(documentId);
    const finalUrl = document.signedFileUrl || document.currentVersion?.url || null;

    logger.info(`[GroupDocumentUseCases] Group finalize retry resolved as already completed: document=${documentId}`);
    metrics.incr("group_finalize.already_completed", { documentId, groupId: String(groupId) });

    return {
      document,
      url: finalUrl,
      accessCode: accessCode || null,
      alreadyFinalized: true,
    };
  }

  async _enqueueGroupFinalizeJob({
    groupId,
    documentId,
    userId,
    documentVersionId,
    signaturesPayload,
    firstSignatureId,
    verificationUrl,
    auditTrailMode,
    idempotencyKey,
  }) {
    const ctx = this.context;
    if (!ctx.signingJobService) {
      throw CommonError.InternalServerError(
        "signingJobService tidak di-inject; tidak bisa enqueue group_finalize job.",
      );
    }
    if (!idempotencyKey) {
      throw CommonError.BadRequest(
        "Header 'Idempotency-Key' wajib diisi untuk submit finalisasi dokumen grup.",
      );
    }

    const slimSignatures = signaturesPayload.map((signature) => ({
      id: signature.id,
      signatureImageUrl: signature.signatureImageUrl,
      pageNumber: signature.pageNumber,
      positionX: signature.positionX,
      positionY: signature.positionY,
      width: signature.width,
      height: signature.height,
      method: signature.method || "canvas",
      category: signature.category || "signing",
      signerName: signature.signerName,
      signerEmail: signature.signerEmail,
      ipAddress: signature.ipAddress || null,
      signedAt: signature.signedAt,
      metadata: signature.metadata || null,
    }));

    const enqueueResult = await ctx.signingJobService.enqueueJob({
      type: "group_finalize",
      userId,
      documentId,
      groupId,
      idempotencyKey,
      payloadJson: {
        documentVersionId,
        firstSignatureId,
        signatures: slimSignatures,
        options: {
          displayQrCode: true,
          verificationUrl,
          auditTrailMode: auditTrailMode || "embedded",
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

  _dedupeSignaturesBySigner(signatures) {
    const uniqueSignaturesMap = new Map();
    signatures.forEach((signature) => {
      uniqueSignaturesMap.set(String(signature.signerId), signature);
    });
    return Array.from(uniqueSignaturesMap.values());
  }
}

export default GroupDocumentFinalizationUseCases;
