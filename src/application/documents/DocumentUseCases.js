import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { DocumentAccessGuard } from "../../domain/DocumentAccessGuard.js";
import { FileUploadPipeline } from "../../infrastructure/upload/FileUploadPipeline.js";
import { StorageCleaner } from "../../infrastructure/storage/StorageCleaner.js";
import { RealtimeEmitter } from "../../infrastructure/realtime/RealtimeEmitter.js";
import { invalidatePattern } from "../../lib/cache.js";

import { DocumentUploadUseCases } from "./DocumentUploadUseCases.js";
import { DocumentQueryUseCases } from "./DocumentQueryUseCases.js";
import { DocumentMetadataUseCases } from "./DocumentMetadataUseCases.js";
import { DocumentVersionUseCases } from "./DocumentVersionUseCases.js";
import { DocumentTrashUseCases } from "./DocumentTrashUseCases.js";
import { DocumentFileUrlUseCases } from "./DocumentFileUrlUseCases.js";

const _docsListInvalidationPattern = (userId) => `docs:list:${userId}:*`;

export class DocumentUseCases {
  constructor({
    documentRepository,
    versionRepository,
    signatureRepository,
    fileStorage,
    userService,
    groupMemberRepository = null,
    auditService = null,
    io = null,
    uploadPipeline = null,
    storageCleaner = null,
    accessGuard = null,
    realtimeEmitter = null,
  } = {}) {
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.signatureRepository = signatureRepository;
    this.fileStorage = fileStorage;
    this.userService = userService;
    this.groupMemberRepository = groupMemberRepository;
    this.auditService = auditService;
    this.uploadPipeline = uploadPipeline || new FileUploadPipeline({
      fileStorage,
      maxFileSize: DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE,
    });
    this.storageCleaner = storageCleaner || new StorageCleaner({ fileStorage });
    this.accessGuard = accessGuard || new DocumentAccessGuard({ groupMemberRepository });
    this.realtimeEmitter = realtimeEmitter || new RealtimeEmitter({ io });

    this.uploadUseCases = new DocumentUploadUseCases(this);
    this.queryUseCases = new DocumentQueryUseCases(this);
    this.metadataUseCases = new DocumentMetadataUseCases(this);
    this.versionUseCases = new DocumentVersionUseCases(this);
    this.trashUseCases = new DocumentTrashUseCases(this);
    this.fileUrlUseCases = new DocumentFileUrlUseCases(this);
  }

  async _processDocumentUpload(userId, file) {
    return this.uploadPipeline.upload(userId, file);
  }

  async _safeDeleteUploadedFile(filePath) {
    return this.storageCleaner.safeDelete(filePath);
  }

  _cleanupUploadedFilesInBackground(filePaths, context = "storage cleanup") {
    const safePaths = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
    if (!safePaths.length) return;

    void (async () => {
      for (const filePath of safePaths) {
        try {
          await this._safeDeleteUploadedFile(filePath);
        } catch (err) {
          console.warn(`[${context}] Gagal cleanup file ${filePath}: ${err.message}`);
        }
      }
    })().catch((err) => {
      console.warn(`[${context}] Background cleanup gagal: ${err.message}`);
    });
  }

  async _verifyAccess(document, userId, errorMessage) {
    return this.accessGuard.verifyAccess(document, userId, errorMessage);
  }

  _emitToGroup(groupId, event, data) {
    this.realtimeEmitter.emitToGroup(groupId, event, data);
  }

  async _invalidateDocsListCache(userId) {
    if (!userId) return;
    await invalidatePattern(_docsListInvalidationPattern(userId));
  }

  async getDocumentById(documentId, userId) {
    const document = await this.documentRepository.findById(documentId, userId);
    if (!document) throw DocumentError.NotFound(documentId);
    await this._verifyAccess(document, userId);
    return document;
  }

  createDocument(...args) {
    return this.uploadUseCases.createDocument(...args);
  }

  getPresignedUrl(...args) {
    return this.uploadUseCases.getPresignedUrl(...args);
  }

  confirmDirectUpload(...args) {
    return this.uploadUseCases.confirmDirectUpload(...args);
  }

  getAllDocuments(...args) {
    return this.queryUseCases.getAllDocuments(...args);
  }

  getDocumentHistory(...args) {
    return this.queryUseCases.getDocumentHistory(...args);
  }

  updateDocument(...args) {
    return this.metadataUseCases.updateDocument(...args);
  }

  deleteVersion(...args) {
    return this.versionUseCases.deleteVersion(...args);
  }

  useOldVersion(...args) {
    return this.versionUseCases.useOldVersion(...args);
  }

  deleteDocument(...args) {
    return this.trashUseCases.deleteDocument(...args);
  }

  getMyDeletedDocuments(...args) {
    return this.trashUseCases.getMyDeletedDocuments(...args);
  }

  restoreMyDocument(...args) {
    return this.trashUseCases.restoreMyDocument(...args);
  }

  hardDeleteDocument(...args) {
    return this.trashUseCases.hardDeleteDocument(...args);
  }

  getDocumentFileUrl(...args) {
    return this.fileUrlUseCases.getDocumentFileUrl(...args);
  }

  getVersionFileUrl(...args) {
    return this.fileUrlUseCases.getVersionFileUrl(...args);
  }

  getDocumentFilePath(...args) {
    return this.fileUrlUseCases.getDocumentFilePath(...args);
  }

  getAuditTrailUrl(...args) {
    return this.fileUrlUseCases.getAuditTrailUrl(...args);
  }
}
