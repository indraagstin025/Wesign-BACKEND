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
    this.signatureUseCases = new GroupDocumentSignatureUseCases({
      groupSignatureRepository: this.groupSignatureRepository,
      groupDocumentSignerRepository: this.groupDocumentSignerRepository,
      documentRepository: this.documentRepository,
      versionRepository: this.versionRepository,
      groupMemberRepository: this.groupMemberRepository,
      auditService: this.auditService,
      notificationService: this.notificationService,
      io: this.realtimeEmitter?.io || null,
    });
  }

  // ─── Facade — D-17: signature eksplisit, tanpa `...args` ─────────────────

  // Lifecycle
  createGroupDocument(userId, groupId, file, title, signerUserIds = []) {
    return this.lifecycleUseCases.createGroupDocument(userId, groupId, file, title, signerUserIds);
  }

  getGroupDocumentPresignedUrl(userId, groupId, fileName, contentType = "application/pdf") {
    return this.lifecycleUseCases.getGroupDocumentPresignedUrl(userId, groupId, fileName, contentType);
  }

  confirmGroupDocumentDirectUpload(userId, groupId, payload) {
    return this.lifecycleUseCases.confirmGroupDocumentDirectUpload(userId, groupId, payload);
  }

  assignDocumentToGroup(documentId, groupId, userId, signerUserIds = []) {
    return this.lifecycleUseCases.assignDocumentToGroup(documentId, groupId, userId, signerUserIds);
  }

  unassignDocumentFromGroup(groupId, documentId, userId) {
    return this.lifecycleUseCases.unassignDocumentFromGroup(groupId, documentId, userId);
  }

  deleteGroupDocument(documentId, userId, groupId = null) {
    return this.lifecycleUseCases.deleteGroupDocument(documentId, userId, groupId);
  }

  getGroupDocumentDetail(groupId, documentId, userId, options = {}) {
    return this.lifecycleUseCases.getGroupDocumentDetail(groupId, documentId, userId, options);
  }

  getDeletedGroupDocuments(groupId, userId, options = {}) {
    return this.lifecycleUseCases.getDeletedGroupDocuments(groupId, userId, options);
  }

  restoreGroupDocument(groupId, documentId, userId) {
    return this.lifecycleUseCases.restoreGroupDocument(groupId, documentId, userId);
  }

  // Signer
  updateGroupDocumentSigners(groupId, documentId, userId, newUserIds) {
    return this.signerUseCases.updateGroupDocumentSigners(groupId, documentId, userId, newUserIds);
  }

  // Finalization
  finalizeGroupDocument(groupId, documentId, userId, options = {}) {
    return this.finalizationUseCases.finalizeGroupDocument(groupId, documentId, userId, options);
  }

  // Signature
  saveDraft(userId, documentId, signatureData) {
    return this.signatureUseCases.saveDraft(userId, documentId, signatureData);
  }

  updateDraftPosition(userId, signatureId, positionData) {
    return this.signatureUseCases.updateDraftPosition(userId, signatureId, positionData);
  }

  deleteDraft(userId, signatureId) {
    return this.signatureUseCases.deleteDraft(userId, signatureId);
  }

  signDocument(userId, documentId, signatureData, auditData, req = null) {
    return this.signatureUseCases.signDocument(userId, documentId, signatureData, auditData, req);
  }

  rejectDocument(userId, documentId, reason = null) {
    return this.signatureUseCases.rejectDocument(userId, documentId, reason);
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
