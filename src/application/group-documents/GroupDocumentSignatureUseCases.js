import { validateSignatureImageUrl } from "../../domain/SignatureValidator.js";
import { RealtimeEmitter } from "../../infrastructure/realtime/RealtimeEmitter.js";
import { GroupDocumentSignatureDraftUseCases } from "./GroupDocumentSignatureDraftUseCases.js";
import { GroupDocumentSignatureSigningUseCases } from "./GroupDocumentSignatureSigningUseCases.js";
import { GroupDocumentSignatureRejectionUseCases } from "./GroupDocumentSignatureRejectionUseCases.js";
import logger from "../../utils/logger.js";

export class GroupDocumentSignatureUseCases {
  constructor(depsOrContext) {
    if (depsOrContext && typeof depsOrContext._emitToGroup === "function") {
      this.context = depsOrContext;
    } else {
      const {
        groupSignatureRepository,
        groupDocumentSignerRepository,
        documentRepository,
        versionRepository,
        groupMemberRepository,
        auditService,
        io,
        notificationService,
      } = depsOrContext || {};

      this.context = {
        groupSignatureRepository,
        groupDocumentSignerRepository,
        documentRepository,
        versionRepository,
        groupMemberRepository,
        auditService,
        notificationService,
        _emitToGroup(groupId, event, data) {
          if (!io || !groupId) return;
          try {
            io.to(`group_${groupId}`).emit(event, data);
          } catch (err) {
            logger.warn(`[GroupDocumentSignatureUseCases] emit gagal group=${groupId} event=${event}: ${err?.message || err}`);
          }
        },
        _validateSignatureImageUrl(url) {
          return validateSignatureImageUrl(url, { allowHttps: true });
        },
      };
    }

    this.draftUseCases = new GroupDocumentSignatureDraftUseCases(this.context);
    this.signingUseCases = new GroupDocumentSignatureSigningUseCases(this.context);
    this.rejectionUseCases = new GroupDocumentSignatureRejectionUseCases(this.context);
  }

  saveDraft(...args) {
    return this.draftUseCases.saveDraft(...args);
  }

  updateDraftPosition(...args) {
    return this.draftUseCases.updateDraftPosition(...args);
  }

  deleteDraft(...args) {
    return this.draftUseCases.deleteDraft(...args);
  }

  signDocument(...args) {
    return this.signingUseCases.signDocument(...args);
  }

  rejectDocument(...args) {
    return this.rejectionUseCases.rejectDocument(...args);
  }

  _validateSignatureImageUrl(url) {
    return this.context._validateSignatureImageUrl
      ? this.context._validateSignatureImageUrl(url)
      : validateSignatureImageUrl(url, { allowHttps: true });
  }
}

export default GroupDocumentSignatureUseCases;
