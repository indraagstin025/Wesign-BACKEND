import CommonError from "../../errors/CommonError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { DocumentAccessGuard } from "../../domain/DocumentAccessGuard.js";
import { GroupDocumentPolicy } from "../../domain/GroupDocumentPolicy.js";
import { FileUploadPipeline } from "../../infrastructure/upload/FileUploadPipeline.js";
import { StorageCleaner } from "../../infrastructure/storage/StorageCleaner.js";
import { RealtimeEmitter } from "../../infrastructure/realtime/RealtimeEmitter.js";
import { Hasher } from "../../infrastructure/hashing/Hasher.js";
import { validateSignatureImageUrl } from "../../domain/SignatureValidator.js";
import { GroupDocumentLifecycleUseCases } from "./GroupDocumentLifecycleUseCases.js";
import { GroupDocumentSignerUseCases } from "./GroupDocumentSignerUseCases.js";
import { GroupDocumentFinalizationUseCases } from "./GroupDocumentFinalizationUseCases.js";
import { GroupDocumentSignatureUseCases } from "./GroupDocumentSignatureUseCases.js";
import { invalidateGroupDocumentMutationCache } from "../group-management/GroupCacheHelper.js";
import logger from "../../utils/logger.js";

/**
 * Facade kompatibilitas untuk controller lama.
 *
 * Implementasi public workflow dibagi ke lifecycle/signer/finalization use case,
 * sementara facade ini menyimpan dependency dan helper bersama agar API lama
 * tetap stabil, termasuk test yang memutasi dependency setelah constructor.
 */
export class GroupDocumentUseCases {
  constructor({
    documentRepository,
    versionRepository,
    groupMemberRepository,
    groupDocumentSignerRepository,
    groupSignatureRepository,
    fileStorage,
    userService,
    pdfService,
    notificationService,
    io,
    uploadPipeline = null,
    storageCleaner = null,
    accessGuard = null,
    groupDocumentPolicy = null,
    realtimeEmitter = null,
    hasher = null,
    signingJobService = null,
    groupDocumentWorkflowRepository = null,
  } = {}) {
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.groupMemberRepository = groupMemberRepository;
    this.groupDocumentSignerRepository = groupDocumentSignerRepository;
    this.groupSignatureRepository = groupSignatureRepository;
    this.pdfService = pdfService;
    this.notificationService = notificationService;
    this.fileStorage = fileStorage;
    this.userService = userService;
    this.uploadPipeline = uploadPipeline || new FileUploadPipeline({
      fileStorage,
      maxFileSize: DOCUMENT_LIMITS.GROUP_MAX_FILE_SIZE,
    });
    this.storageCleaner = storageCleaner || new StorageCleaner({ fileStorage });
    this.accessGuard = accessGuard || new DocumentAccessGuard({ groupMemberRepository });
    this.groupDocumentPolicy = groupDocumentPolicy || new GroupDocumentPolicy({ groupMemberRepository });
    this.realtimeEmitter = realtimeEmitter || new RealtimeEmitter({ io });
    this.hasher = hasher || new Hasher();
    this.signingJobService = signingJobService;
    this.groupDocumentWorkflowRepository = groupDocumentWorkflowRepository;

    this.lifecycleUseCases = new GroupDocumentLifecycleUseCases(this);
    this.signerUseCases = new GroupDocumentSignerUseCases(this);
    this.finalizationUseCases = new GroupDocumentFinalizationUseCases(this);
    this.signatureUseCases = new GroupDocumentSignatureUseCases(this);
  }

  createGroupDocument(...args) {
    return this.lifecycleUseCases.createGroupDocument(...args);
  }

  getGroupDocumentPresignedUrl(...args) {
    return this.lifecycleUseCases.getGroupDocumentPresignedUrl(...args);
  }

  confirmGroupDocumentDirectUpload(...args) {
    return this.lifecycleUseCases.confirmGroupDocumentDirectUpload(...args);
  }

  assignDocumentToGroup(...args) {
    return this.lifecycleUseCases.assignDocumentToGroup(...args);
  }

  unassignDocumentFromGroup(...args) {
    return this.lifecycleUseCases.unassignDocumentFromGroup(...args);
  }

  updateGroupDocumentSigners(...args) {
    return this.signerUseCases.updateGroupDocumentSigners(...args);
  }

  finalizeGroupDocument(...args) {
    return this.finalizationUseCases.finalizeGroupDocument(...args);
  }

  deleteGroupDocument(...args) {
    return this.lifecycleUseCases.deleteGroupDocument(...args);
  }

  getGroupDocumentDetail(...args) {
    return this.lifecycleUseCases.getGroupDocumentDetail(...args);
  }

  getDeletedGroupDocuments(...args) {
    return this.lifecycleUseCases.getDeletedGroupDocuments(...args);
  }

  restoreGroupDocument(...args) {
    return this.lifecycleUseCases.restoreGroupDocument(...args);
  }

  saveDraft(...args) {
    return this.signatureUseCases.saveDraft(...args);
  }

  updateDraftPosition(...args) {
    return this.signatureUseCases.updateDraftPosition(...args);
  }

  deleteDraft(...args) {
    return this.signatureUseCases.deleteDraft(...args);
  }

  signDocument(...args) {
    return this.signatureUseCases.signDocument(...args);
  }

  rejectDocument(...args) {
    return this.signatureUseCases.rejectDocument(...args);
  }

  async _processDocumentUpload(userId, file) {
    return this.uploadPipeline.upload(userId, file);
  }

  async _safeDeleteUploadedFile(filePath) {
    return this.storageCleaner.safeDelete(filePath);
  }

  async _invalidateGroupDocumentMutationCache(groupId) {
    return invalidateGroupDocumentMutationCache(groupId);
  }

  async _verifyAccess(document, userId, errorMessage) {
    return this.accessGuard.verifyAccess(document, userId, errorMessage);
  }

  async _validateSignerMembership(groupId, signerUserIds) {
    if (!signerUserIds || signerUserIds.length === 0) return;

    const members = await this.groupMemberRepository.findManyByGroupAndUserIds(groupId, signerUserIds);
    const validIds = new Set(members.map((member) => String(member.userId)));
    const invalidSigners = signerUserIds.filter((id) => !validIds.has(String(id)));

    if (invalidSigners.length > 0) {
      throw CommonError.BadRequest(
        `Penanda tangan berikut bukan anggota grup ini: ${invalidSigners.join(", ")}. Tambahkan mereka sebagai anggota terlebih dahulu.`,
      );
    }
  }

  _validateSignatureImageUrl(url) {
    return validateSignatureImageUrl(url, { allowHttps: true });
  }

  _emitToGroup(groupId, event, data) {
    try {
      this.realtimeEmitter.emitToGroup(groupId, event, data);
    } catch (err) {
      logger.warn(`[GroupDocumentUseCases] realtime emit gagal: ${err?.message || err}`);
    }
  }

  async _notifySignersBestEffort(userIds, title, groupName) {
    if (!userIds?.length || !this.notificationService?.notifySigners) return;
    try {
      await this.notificationService.notifySigners(userIds, title, groupName);
    } catch (err) {
      logger.warn(`[GroupDocumentUseCases] notifySigners gagal: ${err?.message || err}`);
    }
  }
}

export default GroupDocumentUseCases;
