import CommonError from "../../errors/CommonError.js";
import {
  DocumentStatus,
  SignatureStatus,
  SignatureMethod,
  SignatureCategory,
  AuditAction,
  GROUP_SIGN_CONSENT_TEXT,
} from "../../config/documentConstants.js";
import { metrics } from "../../lib/networkReliabilityMetrics.js";
import logger from "../../utils/logger.js";

export class GroupDocumentSignatureSigningUseCases {
  constructor(context) {
    // N-04: Validasi dependency minimum di constructor (fail loud)
    if (!context || typeof context !== "object") {
      throw CommonError.InternalServerError(
        "[GroupDocumentSignatureSigningUseCases] context wajib di-inject."
      );
    }

    const required = [
      "documentRepository",
      "groupSignatureRepository",
      "groupDocumentSignerRepository",
      "groupMemberRepository",
      "_emitToGroup",
      "_validateSignatureImageUrl",
    ];
    for (const name of required) {
      if (!context[name]) {
        throw CommonError.InternalServerError(
          `[GroupDocumentSignatureSigningUseCases] Dependency '${name}' wajib tersedia di context.`
        );
      }
    }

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

    const existingSignature = await ctx.groupSignatureRepository.findBySignerAndVersion(
      safeUserId,
      currentVersionId
    );

    // D-16: satu timestamp untuk consent & signedAt
    const now = new Date();

    const payload = {
      userId: safeUserId,
      documentVersionId: currentVersionId,
      status: SignatureStatus.SIGNED,
      storageKey: signatureData.storageKey || null,
      consentText: GROUP_SIGN_CONSENT_TEXT,
      consentTimestamp: now,
      signerPublicKey: signatureData.signerPublicKey || null,
      method: signatureData.method || SignatureMethod.CANVAS,
      category: signatureData.category || SignatureCategory.SIGNING,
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
      signedAt: now,
    };

    // Signing utama — atomic via signWithTransaction (di dalam repository)
    const { finalSignature, pendingCount } = await ctx.groupSignatureRepository.signWithTransaction({
      documentId,
      userId: safeUserId,
      existingSignatureId: existingSignature?.id || null,
      payload,
    });

    const isReadyToFinalize = pendingCount === 0;

    // Best-effort: audit, emit, notify — tidak boleh menggagalkan response utama
    await this._bestEffortAudit(safeUserId, documentId, document.title, req);
    this._emitSignatureAdded(document.groupId, documentId, safeUserId, pendingCount, isReadyToFinalize);

    if (isReadyToFinalize) {
      await this._notifyAdminsReadyToFinalize(document);
    }

    return {
      ...finalSignature,
      isComplete: false,
      readyToFinalize: isReadyToFinalize,
      remainingSigners: pendingCount,
      message: isReadyToFinalize
        ? "Seluruh penanda tangan selesai. Menunggu finalisasi Admin."
        : "Tanda tangan disimpan.",
    };
  }

  async _resolvePendingGroupSignerOrRetry(safeUserId, documentId) {
    const ctx = this.context;

    const signerRequest = await ctx.groupDocumentSignerRepository.findPendingByUserAndDoc(
      safeUserId,
      documentId
    );
    if (signerRequest) return { signerRequest };

    const existingRequest = await ctx.groupDocumentSignerRepository.findByUserAndDoc(
      safeUserId,
      documentId
    );
    const existingSignature = existingRequest?.signatureGroup;

    if (
      existingRequest?.status === SignatureStatus.SIGNED &&
      (existingSignature?.status === SignatureStatus.SIGNED ||
        existingSignature?.status === SignatureStatus.FINAL)
    ) {
      const pendingCount = await ctx.groupDocumentSignerRepository.countPendingSigners(documentId);

      logger.info(
        `[GroupDocumentSignatureSigningUseCases] Group signer retry resolved as already signed: document=${documentId} user=${safeUserId}`
      );
      metrics.incr("group_sign.already_signed", { documentId, userId: safeUserId });

      return {
        alreadySignedResponse: this._buildAlreadySignedGroupResponse(existingSignature, pendingCount),
      };
    }

    throw CommonError.Forbidden(
      "Anda tidak terdaftar sebagai penanda tangan atau sudah menandatangani."
    );
  }

  _buildAlreadySignedGroupResponse(existingSignature, pendingCount) {
    const isReadyToFinalize = pendingCount === 0;
    return {
      ...existingSignature,
      isComplete: false,
      readyToFinalize: isReadyToFinalize,
      remainingSigners: pendingCount,
      alreadySigned: true,
      message: isReadyToFinalize
        ? "Tanda tangan sudah tersimpan. Menunggu finalisasi Admin."
        : "Tanda tangan sudah tersimpan.",
    };
  }

  _assertGroupDocumentSignable(document) {
    if (!document) throw CommonError.NotFound();
    if (!document.currentVersionId) {
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }
    if (document.status !== DocumentStatus.PENDING) {
      throw CommonError.BadRequest("Dokumen tidak dalam status pending — tidak bisa ditandatangani.");
    }
  }

  /**
   * Best-effort audit log — tidak menggagalkan response utama jika audit gagal.
   */
  async _bestEffortAudit(userId, documentId, title, req) {
    const ctx = this.context;
    if (!ctx.auditService) return;

    try {
      await ctx.auditService.log(
        AuditAction.SIGN_GROUP,
        userId,
        documentId,
        `User menandatangani dokumen: ${title}`,
        req
      );
    } catch (err) {
      logger.warn(
        `[GroupDocumentSignatureSigningUseCases] Best-effort audit log gagal: ${err?.message || err}`
      );
    }
  }

  /**
   * Best-effort realtime emit — bungkus try/catch agar tidak menggagalkan response.
   */
  _emitSignatureAdded(groupId, documentId, actorId, pendingCount, isReadyToFinalize) {
    try {
      this.context._emitToGroup(groupId, "group_document_update", {
        action: "signature_added",
        documentId,
        actorId,
        isReadyToFinalize,
        remainingSigners: pendingCount,
        message: `Satu tanda tangan ditambahkan. ${
          isReadyToFinalize ? "Dokumen siap difinalisasi!" : ""
        }`,
      });
    } catch (err) {
      logger.warn(
        `[GroupDocumentSignatureSigningUseCases] Gagal emit signature_added: ${err?.message || err}`
      );
    }
  }

  async _notifyAdminsReadyToFinalize(document) {
    const ctx = this.context;
    if (!ctx.notificationService) return;

    try {
      const admins = await ctx.groupMemberRepository.findAllAdminsByGroupId(document.groupId);
      if (admins.length === 0) {
        logger.warn(
          `[GroupDocumentSignatureSigningUseCases] Tidak ada admin grup ${document.groupId} untuk dinotifikasi.`
        );
        return;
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
          logger.warn(
            `[GroupDocumentSignatureSigningUseCases] Gagal notify admin ${admins[idx].userId}: ${
              r.reason?.message || r.reason
            }`
          );
        }
      });
    } catch (err) {
      logger.warn(
        `[GroupDocumentSignatureSigningUseCases] Gagal fetch/notify admins: ${err?.message || err}`
      );
    }
  }
}

export default GroupDocumentSignatureSigningUseCases;