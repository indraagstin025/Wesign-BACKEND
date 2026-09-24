import DocumentError from "../../errors/DocumentError.js";
import CommonError from "../../errors/CommonError.js";
import { DocumentStatus } from "../../config/documentConstants.js";
import { isSameId } from "../../utils/idUtils.js";

export class GroupDocumentSignerUseCases {
  constructor(context) {
    this.context = context;
  }

  async updateGroupDocumentSigners(groupId, documentId, userId, newUserIds) {
    const ctx = this.context;
    const document = await ctx.documentRepository.findById(documentId, userId);
    if (!document || !isSameId(document.groupId, groupId)) throw DocumentError.NotFound();

    await ctx.groupDocumentPolicy.assertCanUpdateSigners(document, userId);

    const normalizedNewUserIds = Array.isArray(newUserIds)
      ? Array.from(new Set(newUserIds.filter(Boolean).map(String)))
      : [];

    if (ctx.groupDocumentWorkflowRepository) {
      const { updatedDoc, toAdd } = await ctx.groupDocumentWorkflowRepository.replaceSignersAndStatusAtomic({
        groupId,
        documentId,
        newUserIds: normalizedNewUserIds,
      });

      if (toAdd.length > 0) {
        await ctx._notifySignersBestEffort(toAdd, document.title, document.group?.name);
      }

      this._emitSignerUpdate(groupId, documentId);
      await ctx._invalidateGroupDocumentMutationCache(groupId);
      return updatedDoc;
    }

    const currentSigners = await ctx.groupDocumentSignerRepository.findAllByDocumentId(documentId);
    const currentSignerIds = currentSigners.map((signer) => String(signer.userId));
    const toAdd = normalizedNewUserIds.filter((id) => !currentSignerIds.includes(id));
    const toRemove = currentSignerIds.filter((id) => !normalizedNewUserIds.includes(id));

    for (const userIdToRemove of toRemove) {
      const signer = currentSigners.find((item) => String(item.userId) === userIdToRemove);
      if (signer?.status === "SIGNED") {
        throw CommonError.BadRequest(`User ${signer.user?.name || signer.userId} sudah tanda tangan.`);
      }
    }

    if (toAdd.length > 0) {
      await ctx._validateSignerMembership(groupId, toAdd);
    }

    if (toRemove.length > 0 || toAdd.length > 0) {
      await ctx.groupDocumentSignerRepository.replacePendingSigners(documentId, toRemove, toAdd);
    }
    if (toAdd.length > 0) {
      await ctx._notifySignersBestEffort(toAdd, document.title, document.group?.name);
    }

    const newStatus = normalizedNewUserIds.length > 0 ? DocumentStatus.PENDING : DocumentStatus.DRAFT;
    const updatedDoc = await ctx.documentRepository.update(documentId, { status: newStatus });

    this._emitSignerUpdate(groupId, documentId);
    await ctx._invalidateGroupDocumentMutationCache(groupId);
    return updatedDoc;
  }

  _emitSignerUpdate(groupId, documentId) {
    this.context._emitToGroup(groupId, "group_document_update", {
      action: "signer_update",
      documentId,
      message: "Daftar penanda tangan diperbarui.",
    });
  }
}

export default GroupDocumentSignerUseCases;
