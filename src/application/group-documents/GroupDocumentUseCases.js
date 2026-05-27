import DocumentError from "../../errors/DocumentError.js";
import CommonError from "../../errors/CommonError.js";
import { DOCUMENT_STATUS, USER_QUOTAS } from "../../config/constants.js";
import { DocumentAccessGuard } from "../../domain/DocumentAccessGuard.js";
import { FileUploadPipeline } from "../../infrastructure/upload/FileUploadPipeline.js";
import { StorageCleaner } from "../../infrastructure/storage/StorageCleaner.js";
import { RealtimeEmitter } from "../../infrastructure/realtime/RealtimeEmitter.js";
import { Hasher } from "../../infrastructure/hashing/Hasher.js";
import { buildVerificationUrl } from "../../utils/urlHelper.js";
import { validateSignatureImageUrl } from "../../domain/SignatureValidator.js";
import { AuditTrailUploader } from "../../infrastructure/pdf/AuditTrailUploader.js";
import { metrics } from "../../lib/networkReliabilityMetrics.js";
import { isSigningJobEnabled } from "../../config/signingJobConfig.js";

/**
 * Service khusus untuk menangani operasional dokumen di dalam grup.
 * Memisahkan tanggung jawab dari GroupService agar lebih fokus pada kolaborasi.
 */
export class GroupDocumentUseCases {
  /**
   * @param {Object} documentRepository
   * @param {Object} versionRepository
   * @param {Object} groupMemberRepository
   * @param {Object} groupDocumentSignerRepository
   * @param {Object} groupSignatureRepository
   * @param {Object} fileStorage
   * @param {Object} userService
   * @param {Object} pdfService
   * @param {Object} notificationService
   * @param {Object} io
   * @param {Object} [signingJobService] - Phase 4: bila ada + flag aktif,
   *   `finalizeGroupDocument` akan enqueue job alih-alih burn PDF di
   *   request path.
   */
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
    realtimeEmitter = null,
    hasher = null,
    signingJobService = null,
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
    this.uploadPipeline = uploadPipeline || new FileUploadPipeline({ fileStorage });
    this.storageCleaner = storageCleaner || new StorageCleaner({ fileStorage });
    this.accessGuard = accessGuard || new DocumentAccessGuard({ groupMemberRepository });
    this.realtimeEmitter = realtimeEmitter || new RealtimeEmitter({ io });
    this.hasher = hasher || new Hasher();
    this.signingJobService = signingJobService;
  }

  async _processDocumentUpload(userId, file) {
    return this.uploadPipeline.upload(userId, file);
  }

  async _safeDeleteUploadedFile(filePath) {
    return this.storageCleaner.safeDelete(filePath);
  }

  async _verifyAccess(document, userId, errorMessage) {
    return this.accessGuard.verifyAccess(document, userId, errorMessage);
  }

  /**
   * [GS-4/5/6] Validasi bahwa semua signerUserIds adalah member aktif di grup.
   * Mencegah assign signer yang bukan anggota — dokumen akan stuck "Pending"
   * karena signer tidak bisa akses.
   *
   * [H-5] Sebelumnya loop `findByGroupAndUser` per signer → N+1 round-trip.
   * Sekarang batch query 1 round-trip dengan `findManyByGroupAndUserIds`.
   * @private
   */
  async _validateSignerMembership(groupId, signerUserIds) {
    if (!signerUserIds || signerUserIds.length === 0) return;

    const members = await this.groupMemberRepository.findManyByGroupAndUserIds(groupId, signerUserIds);
    const validIds = new Set(members.map((m) => String(m.userId)));
    const invalidSigners = signerUserIds.filter((id) => !validIds.has(String(id)));

    if (invalidSigners.length > 0) {
      throw CommonError.BadRequest(
        `Penanda tangan berikut bukan anggota grup ini: ${invalidSigners.join(", ")}. Tambahkan mereka sebagai anggota terlebih dahulu.`
      );
    }
  }

  /**
   * [GS-2, L-1] Validasi signatureImageUrl — delegasi ke helper terpusat.
   * Strict: hanya menerima data URI (tidak terima https://).
   * @private
   */
  _validateSignatureImageUrl(url) {
    return validateSignatureImageUrl(url, { allowHttps: false });
  }

  /**
   * Membuat dokumen baru untuk grup.
   */
  async createGroupDocument(userId, groupId, file, title, signerUserIds) {
    // [GS-5] Validasi signer membership sebelum upload (fail-fast)
    await this._validateSignerMembership(groupId, signerUserIds);

    const { hash, filePath } = await this._processDocumentUpload(userId, file);


    const existingFileInGroup = await this.versionRepository.findGroupByHash(groupId, hash);
    if (existingFileInGroup) {
      await this._safeDeleteUploadedFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    const existingTitleInGroup = await this.documentRepository.findGroupByTitle(groupId, title);
    if (existingTitleInGroup) {
      await this._safeDeleteUploadedFile(filePath);
      throw DocumentError.DuplicateTitle(title);
    }

    let newDoc;
    try {
      newDoc = await this.documentRepository.createGroupDocument(
        userId,
        groupId,
        title,
        filePath,
        hash,
        signerUserIds
      );
    } catch (err) {
      await this._safeDeleteUploadedFile(filePath);
      throw err;
    }

    if (signerUserIds?.length > 0) {
      const group = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
      await this.notificationService.notifySigners(signerUserIds, title, group?.group?.name);
    }

    this._emitToGroup(groupId, "group_document_update", {
      action: "new_document",
      document: newDoc,
      message: `Dokumen baru "${title}" ditambahkan.`,
    });

    return newDoc;
  }

  /**
   * Memindahkan dokumen draft personal ke grup.
   */
  async assignDocumentToGroup(documentId, groupId, userId, signerUserIds = []) {
    const document = await this.documentRepository.findByIdSimple(documentId);
    if (!document) throw DocumentError.NotFound(documentId);
    if (document.userId !== userId) throw DocumentError.Unauthorized();
    if (document.status !== DOCUMENT_STATUS.DRAFT) throw CommonError.BadRequest("Hanya dokumen draft yang bisa dipindahkan.");

    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw CommonError.Forbidden("Anda bukan anggota grup ini.");

    const maxFiles = USER_QUOTAS.MAX_DOCS_PER_GROUP;
    const currentDocCount = await this.documentRepository.countByGroupId(groupId);
    if (currentDocCount >= maxFiles) throw CommonError.Forbidden("Kapasitas grup penuh.");

    // [GS-4] Validasi signer membership sebelum assign
    await this._validateSignerMembership(groupId, signerUserIds);

    const currentVersion = document.currentVersionId
      ? await this.versionRepository.findMetadataById(document.currentVersionId)
      : null;
    if (currentVersion?.hash) {
      const existingFileInGroup = await this.versionRepository.findGroupByHash(
        groupId,
        currentVersion.hash,
        { excludeDocumentId: documentId }
      );
      if (existingFileInGroup) throw DocumentError.AlreadyExists();
    }

    const existingTitleInGroup = await this.documentRepository.findGroupByTitle(
      groupId,
      document.title,
      { excludeDocumentId: documentId }
    );
    if (existingTitleInGroup) throw DocumentError.DuplicateTitle(document.title);

    const dataToUpdate = { groupId, status: signerUserIds.length > 0 ? DOCUMENT_STATUS.PENDING : DOCUMENT_STATUS.DRAFT };

    if (signerUserIds.length > 0) {
      await this.groupDocumentSignerRepository.createSigners(documentId, signerUserIds);
      await this.notificationService.notifySigners(signerUserIds, document.title, member.group.name);
    }

    const updatedDoc = await this.documentRepository.update(documentId, dataToUpdate);

    this._emitToGroup(groupId, "group_document_update", {
      action: "new_document",
      document: updatedDoc,
      message: `Dokumen "${document.title}" dipindahkan ke grup.`,
    });

    return updatedDoc;
  }

  /**
   * Mengeluarkan dokumen dari grup (Kembali ke Privat).
   */
  async unassignDocumentFromGroup(groupId, documentId, userId) {
    const document = await this.documentRepository.findByIdSimple(documentId);
    if (!document || document.groupId !== groupId) throw DocumentError.NotFound();

    await this._verifyAccess(document, userId, "Hanya pemilik atau admin grup yang dapat membatalkan penugasan grup.");

    await this.groupDocumentSignerRepository.deleteByDocumentId(documentId);

    const result = await this.documentRepository.update(documentId, {
      groupId: null,
      status: DOCUMENT_STATUS.DRAFT,
    });

    this._emitToGroup(groupId, "group_document_update", {
      action: "removed_document",
      documentId,
      message: `Dokumen "${document.title}" dikeluarkan dari grup.`,
    });

    return result;
  }

  /**
   * Memperbarui daftar penanda tangan dokumen grup.
   *
   * [M-3] Diff dihitung dari state DB terkini (`findAllByDocumentId`) alih-alih
   *   snapshot `document.signerRequests` dari findById. Ini mencegah race
   *   bila ada update signers concurrent dari tab/admin lain.
   */
  async updateGroupDocumentSigners(groupId, documentId, userId, newUserIds) {
    const document = await this.documentRepository.findById(documentId, userId);
    if (!document || document.groupId !== groupId) throw DocumentError.NotFound();

    await this._verifyAccess(document, userId);

    if (document.status === DOCUMENT_STATUS.COMPLETED) throw CommonError.BadRequest("Dokumen sudah selesai.");

    // [M-3] Refresh signer list dari DB (bukan dari snapshot findById).
    const currentSigners = await this.groupDocumentSignerRepository.findAllByDocumentId(documentId);
    const currentSignerIds = currentSigners.map(s => s.userId);
    const toAdd = newUserIds.filter(id => !currentSignerIds.includes(id));
    const toRemove = currentSignerIds.filter(id => !newUserIds.includes(id));

    for (const rid of toRemove) {
      const s = currentSigners.find(x => x.userId === rid);
      if (s?.status === "SIGNED") throw CommonError.BadRequest(`User ${s.user?.name} sudah tanda tangan.`);
    }

    // [GS-6] Validasi signer baru harus member grup
    if (toAdd.length > 0) {
      await this._validateSignerMembership(groupId, toAdd);
    }

    if (toRemove.length > 0 || toAdd.length > 0) {
      await this.groupDocumentSignerRepository.replacePendingSigners(documentId, toRemove, toAdd);
    }
    if (toAdd.length > 0) {
      await this.notificationService.notifySigners(toAdd, document.title, document.group?.name);
    }

    const newStatus = newUserIds.length > 0 ? DOCUMENT_STATUS.PENDING : DOCUMENT_STATUS.DRAFT;
    const updatedDoc = await this.documentRepository.update(documentId, { status: newStatus });

    this._emitToGroup(groupId, "group_document_update", {
      action: "signer_update",
      documentId,
      message: "Daftar penanda tangan diperbarui.",
    });

    return updatedDoc;
  }

  /**
  /**
   * Finalisasi Dokumen Grup (Burn PDF).
   * @param {number} groupId
   * @param {string} documentId
   * @param {string} userId - Admin yang melakukan finalisasi
   * @param {object} [options]
   * @param {string} [options.auditTrailMode="embedded"] - "embedded" | "separate" | "none"
   * @param {string|null} [options.idempotencyKey] - Phase 4: header dari controller.
   *   Wajib saat SIGNING_JOB_ENABLED=true; controller sudah memvalidasi via
   *   `requireIdempotencyKey` middleware. Sync path tidak memakainya.
   * @param {string} [options.signingMode] - "sync" | "job". Default ditentukan
   *   feature flag env. Caller boleh override saat test.
   */
  async finalizeGroupDocument(groupId, documentId, userId, options = {}) {
    const { auditTrailMode = "embedded", idempotencyKey = null, signingMode = null } = options;

    const document = await this.documentRepository.findGroupDocumentById(documentId, groupId, {
      include: { currentVersion: true, group: { include: { admin: true } } },
    });

    if (!document || !document.currentVersion) throw DocumentError.NotFound();

    await this._verifyAccess(document, userId);

    if (document.status === DOCUMENT_STATUS.COMPLETED) {
      const accessCode = await this.groupSignatureRepository.findFinalAccessCodeByDocumentId?.(documentId);
      const finalUrl = document.signedFileUrl || document.currentVersion?.url || null;

      console.info(`[GroupDocumentUseCases] Group finalize retry resolved as already completed: document=${documentId}`);
      metrics.incr("group_finalize.already_completed", { documentId, groupId: String(groupId) });

      return {
        document,
        url: finalUrl,
        accessCode: accessCode || null,
        alreadyFinalized: true,
      };
    }

    const pendingCount = await this.groupDocumentSignerRepository.countPendingSigners(documentId);
    if (pendingCount > 0) throw CommonError.BadRequest(`Masih ada ${pendingCount} orang yang belum tanda tangan.`);

    const rejectedCount = await this.groupDocumentSignerRepository.countRejectedSigners(documentId);
    if (rejectedCount > 0) throw CommonError.BadRequest(`Tidak bisa finalisasi — ada ${rejectedCount} penanda tangan yang menolak dokumen. Ganti atau hapus penanda tangan tersebut terlebih dahulu.`);

    const signaturesData = await this.groupSignatureRepository.findAllByVersionId(document.currentVersionId);
    const allSignatures = (signaturesData || []).filter(sig => sig.status === 'final');

    if (!allSignatures?.length) throw CommonError.BadRequest("Tidak ada tanda tangan final untuk dibakar.");

    const uniqueSignaturesMap = new Map();
    allSignatures.forEach(sig => {
      uniqueSignaturesMap.set(String(sig.signerId), sig);
    });

    const finalSignatures = Array.from(uniqueSignaturesMap.values());

    const signaturesPayload = finalSignatures.map(sig => ({
      ...sig,
      signerName: sig.signer?.name || "Unknown",
      signerEmail: sig.signer?.email || "-",
    }));

    // [L-3] Pakai helper terpusat
    const verificationUrl = buildVerificationUrl(allSignatures[0].id);

    // ── Phase 4: dual-path branching ────────────────────────────────
    const mode = signingMode || (this._shouldEnqueueJob() ? "job" : "sync");

    if (mode === "job") {
      return this._enqueueGroupFinalizeJob({
        groupId,
        documentId,
        userId,
        documentVersionId: document.currentVersionId,
        signaturesPayload,
        firstSignatureId: allSignatures[0].id,
        verificationUrl,
        auditTrailMode,
        idempotencyKey,
      });
    }

    // ── Sync path (legacy) ──────────────────────────────────────────
    return this._executeGroupFinalizeSync({
      groupId,
      documentId,
      userId,
      document,
      signaturesPayload,
      firstSignatureId: allSignatures[0].id,
      verificationUrl,
      auditTrailMode,
    });
  }

  /**
   * @private Phase 4 helper.
   */
  _shouldEnqueueJob() {
    return Boolean(this.signingJobService) && isSigningJobEnabled();
  }

  /**
   * @private
   * Enqueue path. Worker akan create DocumentVersion baru, update Document
   * COMPLETED, dan update accessCode.
   */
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
    if (!this.signingJobService) {
      throw CommonError.InternalServerError(
        "signingJobService tidak di-inject; tidak bisa enqueue group_finalize job.",
      );
    }
    if (!idempotencyKey) {
      throw CommonError.BadRequest(
        "Header 'Idempotency-Key' wajib diisi untuk submit finalisasi dokumen grup.",
      );
    }

    const slimSignatures = signaturesPayload.map((sig) => ({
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
      ipAddress: sig.ipAddress || null,
      signedAt: sig.signedAt,
      metadata: sig.metadata || null,
    }));

    const enqueueResult = await this.signingJobService.enqueueJob({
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

  /**
   * @private
   * Sync legacy path — behaviour tidak diubah, hanya dipindah ke method
   * tersendiri agar branching dual-path lebih terbaca.
   */
  async _executeGroupFinalizeSync({
    groupId,
    documentId,
    userId,
    document,
    signaturesPayload,
    firstSignatureId,
    verificationUrl,
    auditTrailMode,
  }) {
    const { signedFileBuffer, publicUrl, accessCode, auditTrailBuffer } = await this.pdfService.generateSignedPdf(
      document.currentVersionId,
      signaturesPayload,
      { displayQrCode: true, verificationUrl, auditTrailMode }
    );

    if (accessCode) {
      await this.groupSignatureRepository.update(firstSignatureId, { accessCode });
    }

    const newHash = this.hasher.sha256Hex(signedFileBuffer);

    // [L-2] Upload audit trail terpisah via helper terpusat.
    const auditUploader = new AuditTrailUploader(this.fileStorage);
    const auditTrailUrl = await auditUploader.upload(userId, auditTrailBuffer);

    const newVersion = await this.versionRepository.create({
      documentId,
      userId,
      url: publicUrl,
      hash: newHash,
      signedFileHash: newHash,
      auditTrailUrl,
    });

    const updatedDoc = await this.documentRepository.update(documentId, {
      currentVersionId: newVersion.id,
      status: DOCUMENT_STATUS.COMPLETED,
      signedFileUrl: publicUrl,
    });

    this._emitToGroup(groupId, "group_document_update", {
      action: "finalized",
      documentId,
      status: DOCUMENT_STATUS.COMPLETED,
      signedFileUrl: publicUrl,
    });

    return { document: updatedDoc, url: publicUrl, accessCode, mode: "sync" };
  }

  /**
   * Menghapus dokumen grup.
   * Dipastikan aman dari error P2025 circular reference.
   */
  async deleteGroupDocument(documentId, userId) {
    const document = await this.documentRepository.findByIdSimple(documentId);
    if (!document || !document.groupId) throw DocumentError.NotFound();

    const sUserId = String(userId);
    const isOwner = String(document.userId) === sUserId;
    let isAdmin = false;
    if (!isOwner && this.groupMemberRepository) {
      const member = await this.groupMemberRepository.findByGroupAndUser(document.groupId, userId);
      isAdmin = !!(member && member.role === "admin_group");
    }
    if (!isOwner && !isAdmin) {
      throw DocumentError.Forbidden("Hanya pengunggah atau admin grup yang dapat menghapus dokumen ini.");
    }

    // Soft delete: hanya set deletedAt. File tetap utuh untuk restore.
    await this.documentRepository.deleteById(documentId);

    this._emitToGroup(document.groupId, "group_document_update", {
      action: "removed_document",
      document: { id: documentId, title: document.title },
      message: `Dokumen "${document.title}" telah dihapus.`,
    });

    return { message: "Dokumen berhasil dihapus." };
  }

  /**
   * Helper internal untuk realtime emit ke room grup.
   */
  _emitToGroup(groupId, event, data) {
    this.realtimeEmitter.emitToGroup(groupId, event, data);
  }

  // ── Trash (Soft Delete) — Group Document ──────────────────────────────────

  /**
   * Mengambil dokumen grup yang sudah di-soft-delete.
   *
   * [M-8] Member non-admin hanya lihat dokumen miliknya sendiri (Document Owner
   *   pattern). Admin grup tetap lihat semua. Konsisten dengan rekomendasi
   *   roadmap di docs/group-permission-roadmap.md.
   */
  async getDeletedGroupDocuments(groupId, userId, { page = 1, limit = 10 } = {}) {
    // Verifikasi user adalah member grup
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) {
      throw CommonError.Forbidden("Anda bukan anggota grup ini.");
    }

    const isAdmin = member.role === "admin_group";
    return this.documentRepository.findDeleted({
      page,
      limit,
      scope: "group",
      groupId,
      // [M-8] Filter ke dokumen sendiri jika bukan admin.
      userId: isAdmin ? null : String(userId),
    });
  }

  /**
   * Restore dokumen grup dari trash.
   * Hanya pengunggah asli atau admin grup yang boleh restore.
   */
  async restoreGroupDocument(groupId, documentId, userId) {
    const doc = await this.documentRepository.findDeletedById(documentId);
    if (!doc) throw DocumentError.NotFound("Dokumen tidak ditemukan di trash.");

    // Pastikan dokumen memang milik grup ini
    if (doc.groupId !== groupId) {
      throw DocumentError.NotFound("Dokumen tidak ditemukan di trash grup ini.");
    }

    // Auth: hanya owner dokumen atau admin grup
    const sUserId = String(userId);
    const isOwner = String(doc.userId) === sUserId;
    let isAdmin = false;
    if (!isOwner && this.groupMemberRepository) {
      const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
      isAdmin = !!(member && member.role === "admin_group");
    }
    if (!isOwner && !isAdmin) {
      throw DocumentError.Forbidden("Hanya pengunggah atau admin grup yang dapat me-restore dokumen ini.");
    }

    const restored = await this.documentRepository.restore(documentId);

    this._emitToGroup(groupId, "group_document_update", {
      action: "restored_document",
      document: { id: documentId, title: doc.title },
      message: `Dokumen "${doc.title}" telah dipulihkan.`,
    });

    return restored;
  }
}
