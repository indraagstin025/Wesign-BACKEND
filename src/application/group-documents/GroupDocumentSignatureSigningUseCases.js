import CommonError from "../../errors/CommonError.js";
import { metrics } from "../../lib/networkReliabilityMetrics.js";
import logger from "../../utils/logger.js";

export class GroupDocumentSignatureSigningUseCases {
  constructor(context) {
    this.context = context;
  }

  async signDocument(userId, documentId, signatureData, auditData, req = null) {
    const ctx = this.context;
    const safeUserId = String(userId);

    ctx._validateSignatureImageUrl(signatureData.signatureImageUrl);

    const access = await this._resolvePendingGroupSignerOrRetry(safeUserId, documentId);
    if (access.alreadySignedResponse) return access.alreadySignedResponse;

    const document = await ctx.documentRepository.findByIdSimple(documentId);
    this._assertGroupDocumentSignable(document);

    const currentVersionId = document.currentVersionId;

    const existingSignature = await ctx.groupSignatureRepository.findBySignerAndVersion(safeUserId, currentVersionId);

    const payload = {
      userId: safeUserId,
      documentVersionId: currentVersionId,
      status: "SIGNED",
      storageKey: signatureData.storageKey || null,
      consentText: signatureData.consentText || null,
      consentTimestamp: signatureData.consentTimestamp ? new Date(signatureData.consentTimestamp) : null,
      signerPublicKey: signatureData.signerPublicKey || null,
      method: signatureData.method || "canvas",
      category: signatureData.category || "signing",
      metadata: signatureData.metadata || undefined,
      signatureImageUrl: signatureData.signatureImageUrl,
      positionX: signatureData.positionX,
      positionY: signatureData.positionY,
      pageNumber: signatureData.pageNumber,
      width: signatureData.width || 0,
      height: signatureData.height || 0,
      ipAddress: auditData.ipAddress,
      userAgent: auditData.userAgent,
      accessCode: null,
      signedAt: new Date(),
    };

    const { finalSignature, pendingCount } = await ctx.groupSignatureRepository.signWithTransaction({
      documentId,
      userId: safeUserId,
      existingSignatureId: existingSignature?.id || null,
      payload,
    });

    const isReadyToFinalize = pendingCount === 0;

    if (ctx.auditService) {
      await ctx.auditService.log("SIGN_DOCUMENT_GROUP", safeUserId, documentId, `User menandatangani dokumen: ${document.title}`, req);
    }

    ctx._emitToGroup(document.groupId, "group_document_update", {
      action: "signature_added",
      documentId,
      actorId: safeUserId,
      isReadyToFinalize,
      remainingSigners: pendingCount,
      message: `Satu tanda tangan ditambahkan. ${isReadyToFinalize ? "Dokumen siap difinalisasi!" : ""}`,
    });

    if (isReadyToFinalize) {
      await this._notifyAdminsReadyToFinalize(document);
    }

    return {
      ...finalSignature,
      isComplete: false,
      readyToFinalize: isReadyToFinalize,
      remainingSigners: pendingCount,
      message: isReadyToFinalize ? "Seluruh penanda tangan selesai. Menunggu finalisasi Admin." : "Tanda tangan disimpan.",
    };
  }

  async _resolvePendingGroupSignerOrRetry(safeUserId, documentId) {
    const ctx = this.context;

    const signerRequest = await ctx.groupDocumentSignerRepository.findPendingByUserAndDoc(safeUserId, documentId);
    if (signerRequest) return { signerRequest };

    const existingRequest = await ctx.groupDocumentSignerRepository.findByUserAndDoc(safeUserId, documentId);
    const existingSignature = existingRequest?.signatureGroup;

    if (existingRequest?.status === "SIGNED" && (existingSignature?.status === "SIGNED" || existingSignature?.status === "final")) {
      const pendingCount = await ctx.groupDocumentSignerRepository.countPendingSigners(documentId);

      logger.info(`[GroupDocumentSignatureSigningUseCases] Group signer retry resolved as already signed: document=${documentId} user=${safeUserId}`);
      metrics.incr("group_sign.already_signed", { documentId, userId: safeUserId });

      return { alreadySignedResponse: this._buildAlreadySignedGroupResponse(existingSignature, pendingCount) };
    }

    throw CommonError.Forbidden("Anda tidak terdaftar sebagai penanda tangan atau sudah menandatangani.");
  }

  _buildAlreadySignedGroupResponse(existingSignature, pendingCount) {
    const isReadyToFinalize = pendingCount === 0;
    return {
      ...existingSignature,
      isComplete: false,
      readyToFinalize: isReadyToFinalize,
      remainingSigners: pendingCount,
      alreadySigned: true,
      message: isReadyToFinalize ? "Tanda tangan sudah tersimpan. Menunggu finalisasi Admin." : "Tanda tangan sudah tersimpan.",
    };
  }

  _assertGroupDocumentSignable(document) {
    if (!document) throw CommonError.NotFound();
    if (!document.currentVersionId) {
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }
    if (document.status !== "pending") {
      throw CommonError.BadRequest("Dokumen tidak dalam status pending — tidak bisa ditandatangani.");
    }
  }

  async _notifyAdminsReadyToFinalize(document) {
    const ctx = this.context;
    if (!ctx.notificationService) return;

    const admins = await ctx.groupMemberRepository.findAllAdminsByGroupId(document.groupId);
    if (admins.length === 0) {
      logger.warn(`[GroupDocumentSignatureSigningUseCases] Tidak ada admin grup ${document.groupId} untuk dinotifikasi.`);
    }
    const results = await Promise.allSettled(
      admins.map((admin) =>
        ctx.notificationService.notifyAdminReadyToFinalize(
          admin.userId,
          document.title,
          admin.group?.name || "Grup"
        )
      )
    );
    results.forEach((r, idx) => {
      if (r.status === "rejected") {
        logger.warn(`[GroupDocumentSignatureSigningUseCases] Gagal notify admin ${admins[idx].userId}: ${r.reason?.message || r.reason}`);
      }
    });
  }
}

export default GroupDocumentSignatureSigningUseCases;
