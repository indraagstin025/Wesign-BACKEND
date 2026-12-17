import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { DocumentAccessGuard } from "../../domain/DocumentAccessGuard.js";
import { FileUploadPipeline } from "../../infrastructure/upload/FileUploadPipeline.js";
import { StorageCleaner } from "../../infrastructure/storage/StorageCleaner.js";
import { RealtimeEmitter } from "../../infrastructure/realtime/RealtimeEmitter.js";
import { invalidatePattern } from "../../lib/cache.js";
import { docsListInvalidationPattern } from "../../utils/cacheKeys.js";
import { invalidateUserQuotaCache } from "../users/UserCacheHelper.js";
import logger from "../../utils/logger.js";

import { DocumentUploadUseCases } from "./DocumentUploadUseCases.js";
import { DocumentQueryUseCases } from "./DocumentQueryUseCases.js";
import { DocumentMetadataUseCases } from "./DocumentMetadataUseCases.js";
import { DocumentVersionUseCases } from "./DocumentVersionUseCases.js";
import { DocumentTrashUseCases } from "./DocumentTrashUseCases.js";
import { DocumentFileUrlUseCases } from "./DocumentFileUrlUseCases.js";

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

  /**
   * N-06: Cleanup file(s) dari storage secara RELIABLE (bukan fire-and-forget).
   *
   * Strategi:
   * 1. Jika `cleanupQueue` tersedia → enqueue ke background worker (BullMQ).
   *    Response cepat, cleanup dijamin oleh worker (dengan retry built-in).
   * 2. Jika tidak ada queue → await inline. Response lebih lambat, tapi reliable.
   * 3. TIDAK ADA pola `void (async () => {})()`. Di serverless, IIFE ini bisa
   *    di-freeze sebelum selesai → file orphan menumpuk di B2.
   *
   * @param {string[]} filePaths - Daftar storage key/path.
   * @param {string} [context] - Label untuk logging.
   * @returns {Promise<{ queued: boolean, deleted: number, failed: number }>}
   */
  async _cleanupUploadedFiles(filePaths, context = "storage cleanup") {
    const safePaths = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
    if (!safePaths.length) {
      return { queued: false, deleted: 0, failed: 0 };
    }

    // ─── Jalur 1: queue tersedia → enqueue, tidak blocking ─────────────────
    if (this.cleanupQueue && typeof this.cleanupQueue.enqueue === "function") {
      try {
        await this.cleanupQueue.enqueue({
          type: "delete_files",
          paths: safePaths,
          context,
        });
        return { queued: true, deleted: 0, failed: 0 };
      } catch (err) {
        logger.warn(
          `[${context}] Enqueue cleanup gagal, fallback ke inline: ${err.message}`
        );
        // Lanjut ke jalur 2
      }
    }

    // ─── Jalur 2: fallback inline — await penuh, reliable ──────────────────
    let deleted = 0;
    let failed = 0;
    for (const filePath of safePaths) {
      try {
        await this._safeDeleteUploadedFile(filePath);
        deleted += 1;
      } catch (err) {
        failed += 1;
        logger.warn(`[${context}] Gagal cleanup file ${filePath}: ${err.message}`);
      }
    }
    return { queued: false, deleted, failed };
  }

  async _verifyAccess(document, userId, errorMessage) {
    return this.accessGuard.verifyAccess(document, userId, errorMessage);
  }

  _verifyOwnership(document, userId, errorMessage) {
    return this.accessGuard.verifyOwnership(document, userId, errorMessage);
  }

  _emitToGroup(groupId, event, data) {
    this.realtimeEmitter.emitToGroup(groupId, event, data);
  }

  async _invalidateDocsListCache(userId) {
    if (!userId) return;
    try {
      await Promise.all([
        invalidatePattern(docsListInvalidationPattern(userId)),
        invalidateUserQuotaCache(userId),
      ]);
    } catch (err) {
      logger.warn(`[DocumentUseCases] Gagal invalidasi cache docs list untuk user ${userId}: ${err.message}`);
    }
  }

  async getDocumentById(documentId, userId) {
    const document = await this.documentRepository.findById(documentId, userId);
    if (!document) throw DocumentError.NotFound(documentId);
    await this._verifyAccess(document, userId);
    return document;
  }

  // ─── Facade — D-17/N-05: signature eksplisit, tanpa `...rest` ─────────────

  // Upload
  createDocument(userId, file, title, manualType) {
    return this.uploadUseCases.createDocument(userId, file, title, manualType);
  }

  getPresignedUrl(userId, fileName, contentType = "application/pdf") {
    return this.uploadUseCases.getPresignedUrl(userId, fileName, contentType);
  }

  confirmDirectUpload(userId, payload) {
    return this.uploadUseCases.confirmDirectUpload(userId, payload);
  }

  // Query
  getAllDocuments(userId, search = "", page = 1, limit = 10, status = "") {
    return this.queryUseCases.getAllDocuments(userId, search, page, limit, status);
  }

  getDocumentHistory(documentId, userId) {
    return this.queryUseCases.getDocumentHistory(documentId, userId);
  }

  // Metadata
  updateDocument(documentId, userId, updates) {
    return this.metadataUseCases.updateDocument(documentId, userId, updates);
  }

  // Version
  deleteVersion(documentId, versionId, userId, req = null) {
    return this.versionUseCases.deleteVersion(documentId, versionId, userId, req);
  }

  useOldVersion(documentId, versionId, userId, req = null) {
    return this.versionUseCases.useOldVersion(documentId, versionId, userId, req);
  }

  // Trash
  deleteDocument(documentId, userId, req = null) {
    return this.trashUseCases.deleteDocument(documentId, userId, req);
  }

  getMyDeletedDocuments(userId, { page = 1, limit = 10 } = {}) {
    return this.trashUseCases.getMyDeletedDocuments(userId, { page, limit });
  }

  restoreMyDocument(documentId, userId) {
    return this.trashUseCases.restoreMyDocument(documentId, userId);
  }

  hardDeleteDocument(documentId, userId, req = null) {
    return this.trashUseCases.hardDeleteDocument(documentId, userId, req);
  }

  // File URL
  getDocumentFileUrl(documentId, userId, isDownload = false) {
    return this.fileUrlUseCases.getDocumentFileUrl(documentId, userId, isDownload);
  }

  getVersionFileUrl(documentId, versionId, userId, isDownload = false) {
    return this.fileUrlUseCases.getVersionFileUrl(documentId, versionId, userId, isDownload);
  }

  getDocumentFilePath(documentId, userId) {
    return this.fileUrlUseCases.getDocumentFilePath(documentId, userId);
  }

  getAuditTrailUrl(documentId, userId) {
    return this.fileUrlUseCases.getAuditTrailUrl(documentId, userId);
  }
}

export default DocumentUseCases;