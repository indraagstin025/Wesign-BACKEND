import DocumentError from "../../errors/DocumentError.js";
import CommonError from "../../errors/CommonError.js";
import { DOCUMENT_STATUS } from "../../config/constants.js";

export class GroupDocumentSignerUseCases {
  constructor(context) {
    this.context = context;
  }

  async updateGroupDocumentSigners(groupId, documentId, userId, newUserIds) {
    const ctx = this.context;
    const document = await ctx.documentRepository.findById(documentId, userId);
    if (!document || document.groupId !== groupId) throw DocumentError.NotFound();

    await ctx.groupDocumentPolicy.assertCanUpdateSigners(document, userId);

    if (ctx.groupDocumentWorkflowRepository) {
      const { updatedDoc, toAdd } = await ctx.groupDocumentWorkflowRepository.replaceSignersAndStatusAtomic({
        groupId,
        documentId,
        newUserIds,
      });

      if (toAdd.length > 0) {
        await ctx._notifySignersBestEffort(toAdd, document.title, document.group?.name);
      }

      this._emitSignerUpdate(groupId, documentId);
      await ctx._invalidateGroupDocumentMutationCache(groupId);
      return updatedDoc;
    }

    const currentSigners = await ctx.groupDocumentSignerRepository.findAllByDocumentId(documentId);
    const currentSignerIds = currentSigners.map((signer) => signer.userId);
    const toAdd = newUserIds.filter((id) => !currentSignerIds.includes(id));
    const toRemove = currentSignerIds.filter((id) => !newUserIds.includes(id));

    for (const userIdToRemove of toRemove) {
      const signer = currentSigners.find((item) => item.userId === userIdToRemove);
      if (signer?.status === "SIGNED") {
        throw CommonError.BadRequest(`User ${signer.user?.name} sudah tanda tangan.`);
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

    const newStatus = newUserIds.length > 0 ? DOCUMENT_STATUS.PENDING : DOCUMENT_STATUS.DRAFT;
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
