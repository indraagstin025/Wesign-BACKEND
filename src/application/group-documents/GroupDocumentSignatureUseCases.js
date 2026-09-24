import CommonError from "../../errors/CommonError.js";
import { validateSignatureImageUrl } from "../../domain/SignatureValidator.js";
import { GroupDocumentSignatureDraftUseCases } from "./GroupDocumentSignatureDraftUseCases.js";
import { GroupDocumentSignatureSigningUseCases } from "./GroupDocumentSignatureSigningUseCases.js";
import { GroupDocumentSignatureRejectionUseCases } from "./GroupDocumentSignatureRejectionUseCases.js";
import logger from "../../utils/logger.js";

export class GroupDocumentSignatureUseCases {
  /**
   * Facade untuk operasi tanda tangan dokumen grup.
   *
   * Menerima dependency eksplisit (bukan `depsOrContext`), membangun context
   * internal, lalu mendelegasikan ke sub-use-case. Konsisten dengan pola
   * `GroupDocumentUseCases` & `DocumentSignatureUseCases`.
   */
  constructor({
    groupSignatureRepository,
    groupDocumentSignerRepository,
    documentRepository,
    versionRepository,
    groupMemberRepository,
    auditService = null,
    notificationService = null,
    io = null,
  } = {}) {
    // N-04: Validasi dependency wajib (fail loud di constructor)
    const required = {
      groupSignatureRepository,
      groupDocumentSignerRepository,
      documentRepository,
      versionRepository,
      groupMemberRepository,
    };
    for (const [name, value] of Object.entries(required)) {
      if (!value) {
        throw CommonError.InternalServerError(
          `[GroupDocumentSignatureUseCases] Dependency '${name}' wajib di-inject.`
        );
      }
    }

    // Context internal — sama untuk semua sub-use-case.
    this.context = {
      groupSignatureRepository,
      groupDocumentSignerRepository,
      documentRepository,
      versionRepository,
      groupMemberRepository,
      auditService,
      notificationService,
      _emitToGroup: this._buildEmitToGroup(io),
      _validateSignatureImageUrl: (url) =>
        validateSignatureImageUrl(url, { allowHttps: true }),
    };

    this.draftUseCases = new GroupDocumentSignatureDraftUseCases(this.context);
    this.signingUseCases = new GroupDocumentSignatureSigningUseCases(this.context);
    this.rejectionUseCases = new GroupDocumentSignatureRejectionUseCases(this.context);
  }

  // ─── Facade — D-17: signature eksplisit, tanpa `...args` ─────────────────

  saveDraft(userId, documentId, signatureData) {
    return this.draftUseCases.saveDraft(userId, documentId, signatureData);
  }

  updateDraftPosition(userId, signatureId, positionData) {
    return this.draftUseCases.updateDraftPosition(userId, signatureId, positionData);
  }

  deleteDraft(userId, signatureId) {
    return this.draftUseCases.deleteDraft(userId, signatureId);
  }

  signDocument(userId, documentId, signatureData, auditData, req = null) {
    return this.signingUseCases.signDocument(userId, documentId, signatureData, auditData, req);
  }

  rejectDocument(userId, documentId, reason = null) {
    return this.rejectionUseCases.rejectDocument(userId, documentId, reason);
  }

  /**
   * Helper internal: bikin `_emitToGroup` dari Socket.io instance.
   * Return fungsi no-op kalau `io` tidak tersedia.
   */
  _buildEmitToGroup(io) {
    return (groupId, event, data) => {
      if (!io || !groupId) return;
      try {
        io.to(`group_${groupId}`).emit(event, data);
      } catch (err) {
        logger.warn(
          `[GroupDocumentSignatureUseCases] emit gagal group=${groupId} event=${event}: ${err?.message || err
          }`
        );
      }
    };
  }
}

export default GroupDocumentSignatureUseCases;