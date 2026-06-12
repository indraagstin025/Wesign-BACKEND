import DocumentError from "../../errors/DocumentError.js";
import CommonError from "../../errors/CommonError.js";
import { DOCUMENT_STATUS, USER_QUOTAS } from "../../config/constants.js";

export class GroupDocumentLifecycleUseCases {
  constructor(context) {
    this.context = context;
  }

  async createGroupDocument(userId, groupId, file, title, signerUserIds = []) {
    const ctx = this.context;
    await ctx.groupDocumentPolicy.assertCanUploadGroupDocument(groupId, userId);
    await ctx._validateSignerMembership(groupId, signerUserIds);

    const { hash, filePath } = await ctx._processDocumentUpload(userId, file);

    if (ctx.groupDocumentWorkflowRepository) {
      let newDoc;
      try {
        newDoc = await ctx.groupDocumentWorkflowRepository.createGroupDocumentAtomic({
          userId,
          groupId,
          title,
          url: filePath,
          hash,
          signerUserIds,
          maxFiles: USER_QUOTAS.MAX_DOCS_PER_GROUP,
        });
      } catch (err) {
        await ctx._safeDeleteUploadedFile(filePath);
        throw err;
      }

      await this._notifyNewSigners({ groupId, userId, signerUserIds, title });
      this._emitNewDocument(groupId, newDoc, title);
      await ctx._invalidateGroupDocumentMutationCache(groupId);
      return newDoc;
    }

    const existingFileInGroup = await ctx.versionRepository.findGroupByHash(groupId, hash);
    if (existingFileInGroup) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    const existingTitleInGroup = await ctx.documentRepository.findGroupByTitle(groupId, title);
    if (existingTitleInGroup) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw DocumentError.DuplicateTitle(title);
    }

    let newDoc;
    try {
      newDoc = await ctx.documentRepository.createGroupDocument(
        userId,
        groupId,
        title,
        filePath,
        hash,
        signerUserIds,
      );
    } catch (err) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw err;
    }

    await this._notifyNewSigners({ groupId, userId, signerUserIds, title });
    this._emitNewDocument(groupId, newDoc, title);
    await ctx._invalidateGroupDocumentMutationCache(groupId);
    return newDoc;
  }

  async assignDocumentToGroup(documentId, groupId, userId, signerUserIds = []) {
    const ctx = this.context;
    const document = await ctx.documentRepository.findByIdSimple(documentId);
    if (!document) throw DocumentError.NotFound(documentId);
    await ctx.groupDocumentPolicy.assertCanAssignDocumentToGroup(document, groupId, userId);
    if (document.status !== DOCUMENT_STATUS.DRAFT) {
      throw CommonError.BadRequest("Hanya dokumen draft yang bisa dipindahkan.");
    }

    const member = await ctx.groupMemberRepository.findByGroupAndUser(groupId, userId);

    if (ctx.groupDocumentWorkflowRepository) {
      const updatedDoc = await ctx.groupDocumentWorkflowRepository.assignToGroupAtomic({
        documentId,
        groupId,
        userId,
        signerUserIds,
        maxFiles: USER_QUOTAS.MAX_DOCS_PER_GROUP,
      });

      if (signerUserIds.length > 0) {
        await ctx._notifySignersBestEffort(signerUserIds, document.title, member.group.name);
      }

      this._emitAssignedDocument(groupId, updatedDoc, document.title);
      await ctx._invalidateGroupDocumentMutationCache(groupId);
      return updatedDoc;
    }

    const maxFiles = USER_QUOTAS.MAX_DOCS_PER_GROUP;
    const currentDocCount = await ctx.documentRepository.countByGroupId(groupId);
    if (currentDocCount >= maxFiles) throw CommonError.Forbidden("Kapasitas grup penuh.");

    await ctx._validateSignerMembership(groupId, signerUserIds);

    const currentVersion = document.currentVersionId
      ? await ctx.versionRepository.findMetadataById(document.currentVersionId)
      : null;
    if (currentVersion?.hash) {
      const existingFileInGroup = await ctx.versionRepository.findGroupByHash(
        groupId,
        currentVersion.hash,
        { excludeDocumentId: documentId },
      );
      if (existingFileInGroup) throw DocumentError.AlreadyExists();
    }

    const existingTitleInGroup = await ctx.documentRepository.findGroupByTitle(
      groupId,
      document.title,
      { excludeDocumentId: documentId },
    );
    if (existingTitleInGroup) throw DocumentError.DuplicateTitle(document.title);

    const dataToUpdate = {
      groupId,
      status: signerUserIds.length > 0 ? DOCUMENT_STATUS.PENDING : DOCUMENT_STATUS.DRAFT,
    };

    if (signerUserIds.length > 0) {
      await ctx.groupDocumentSignerRepository.createSigners(documentId, signerUserIds);
      await ctx._notifySignersBestEffort(signerUserIds, document.title, member.group.name);
    }

    const updatedDoc = await ctx.documentRepository.update(documentId, dataToUpdate);
    this._emitAssignedDocument(groupId, updatedDoc, document.title);
    await ctx._invalidateGroupDocumentMutationCache(groupId);
    return updatedDoc;
  }

  async unassignDocumentFromGroup(groupId, documentId, userId) {
    const ctx = this.context;
    const document = await ctx.documentRepository.findByIdSimple(documentId);
    if (!document || document.groupId !== groupId) throw DocumentError.NotFound();

    await ctx.groupDocumentPolicy.assertCanUnassignDocument(document, userId);

    if (ctx.groupDocumentWorkflowRepository) {
      const result = await ctx.groupDocumentWorkflowRepository.unassignFromGroupAtomic({
        groupId,
        documentId,
      });

      this._emitRemovedDocument(groupId, documentId, document.title);
      await ctx._invalidateGroupDocumentMutationCache(groupId);
      return result;
    }

    const currentSigners = await ctx.groupDocumentSignerRepository.findAllByDocumentId(documentId);
    ctx.groupDocumentPolicy.assertNoSignedSignersForUnassign(currentSigners);

    await ctx.groupDocumentSignerRepository.deleteByDocumentId(documentId);

    const result = await ctx.documentRepository.update(documentId, {
      groupId: null,
      status: DOCUMENT_STATUS.DRAFT,
    });

    this._emitRemovedDocument(groupId, documentId, document.title);
    await ctx._invalidateGroupDocumentMutationCache(groupId);
    return result;
  }

  async deleteGroupDocument(documentId, userId) {
    const ctx = this.context;
    const document = await ctx.documentRepository.findByIdSimple(documentId);
    if (!document || !document.groupId) throw DocumentError.NotFound();

    await ctx.groupDocumentPolicy.assertCanDeleteDocument(document, userId);
    await ctx.documentRepository.deleteById(documentId);

    ctx._emitToGroup(document.groupId, "group_document_update", {
      action: "removed_document",
      document: { id: documentId, title: document.title },
      message: `Dokumen "${document.title}" telah dihapus.`,
    });

    await ctx._invalidateGroupDocumentMutationCache(document.groupId);

    return { message: "Dokumen berhasil dihapus." };
  }

  async getGroupDocumentDetail(groupId, documentId, userId, { includeSignatureImages = false } = {}) {
    const ctx = this.context;
    const member = await ctx.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) {
      throw CommonError.Forbidden("Anda bukan anggota grup ini.");
    }

    const signatureGroupInclude = includeSignatureImages
      ? true
      : {
          select: {
            id: true,
            status: true,
            signedAt: true,
            signerId: true,
            pageNumber: true,
            positionX: true,
            positionY: true,
            width: true,
            height: true,
            method: true,
          },
        };

    const document = await ctx.documentRepository.findGroupDocumentById(documentId, groupId, {
      include: {
        currentVersion: true,
        owner: { select: { id: true, name: true } },
        signerRequests: {
          include: {
            user: { select: { id: true, name: true, profilePictureUrl: true } },
            signatureGroup: signatureGroupInclude,
          },
        },
      },
    });

    if (!document) throw DocumentError.NotFound(documentId);
    return document;
  }

  async getDeletedGroupDocuments(groupId, userId, { page = 1, limit = 10 } = {}) {
    const ctx = this.context;
    const member = await ctx.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) {
      throw CommonError.Forbidden("Anda bukan anggota grup ini.");
    }

    const isAdmin = member.role === "admin_group";
    return ctx.documentRepository.findDeleted({
      page,
      limit,
      scope: "group",
      groupId,
      userId: isAdmin ? null : String(userId),
    });
  }

  async restoreGroupDocument(groupId, documentId, userId) {
    const ctx = this.context;
    const doc = await ctx.documentRepository.findDeletedById(documentId);
    if (!doc) throw DocumentError.NotFound("Dokumen tidak ditemukan di trash.");

    if (doc.groupId !== groupId) {
      throw DocumentError.NotFound("Dokumen tidak ditemukan di trash grup ini.");
    }

    await ctx.groupDocumentPolicy.assertCanRestoreDocument(doc, userId);

    const restored = await ctx.documentRepository.restore(documentId);

    ctx._emitToGroup(groupId, "group_document_update", {
      action: "restored_document",
      document: { id: documentId, title: doc.title },
      message: `Dokumen "${doc.title}" telah dipulihkan.`,
    });

    await ctx._invalidateGroupDocumentMutationCache(groupId);

    return restored;
  }

  async _notifyNewSigners({ groupId, userId, signerUserIds, title }) {
    if (!signerUserIds?.length) return;
    const group = await this.context.groupMemberRepository.findByGroupAndUser(groupId, userId);
    await this.context._notifySignersBestEffort(signerUserIds, title, group?.group?.name);
  }

  _emitNewDocument(groupId, document, title) {
    this.context._emitToGroup(groupId, "group_document_update", {
      action: "new_document",
      document,
      message: `Dokumen baru "${title}" ditambahkan.`,
    });
  }

  _emitAssignedDocument(groupId, document, title) {
    this.context._emitToGroup(groupId, "group_document_update", {
      action: "new_document",
      document,
      message: `Dokumen "${title}" dipindahkan ke grup.`,
    });
  }

  _emitRemovedDocument(groupId, documentId, title) {
    this.context._emitToGroup(groupId, "group_document_update", {
      action: "removed_document",
      documentId,
      message: `Dokumen "${title}" dikeluarkan dari grup.`,
    });
  }
}

export default GroupDocumentLifecycleUseCases;
