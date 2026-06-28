import CommonError from "../../errors/CommonError.js";

export class GroupDocumentSignatureRejectionUseCases {
  constructor(context) {
    this.context = context;
  }

  async rejectDocument(userId, documentId, reason = null) {
    const ctx = this.context;
    const safeUserId = String(userId);

    const document = await ctx.documentRepository.findByIdSimple(documentId);
    if (!document) throw CommonError.NotFound("Dokumen tidak ditemukan.");
    if (document.status !== "pending") {
      throw CommonError.BadRequest("Dokumen tidak dalam status pending — tidak bisa ditolak.");
    }

    if (!document.groupId) {
      throw CommonError.BadRequest("Dokumen ini bukan dokumen grup.");
    }
    const member = await ctx.groupMemberRepository.findByGroupAndUser(document.groupId, safeUserId);
    if (!member || member.role !== "admin_group") {
      throw CommonError.Forbidden("Hanya admin grup yang dapat menolak dokumen.");
    }

    const adminSignerRequest = await ctx.groupDocumentSignerRepository.findPendingByUserAndDoc(safeUserId, documentId);
    if (adminSignerRequest) {
      await ctx.groupDocumentSignerRepository.updateStatusToRejected(documentId, safeUserId, reason);
      await ctx.groupSignatureRepository.deleteDrafts(documentId, safeUserId);
    }

    await ctx.documentRepository.update(documentId, { status: "draft" });

    ctx._emitToGroup(document.groupId, "group_document_update", {
      action: "signature_rejected",
      documentId,
      actorId: safeUserId,
      reason: reason || null,
      message: "Admin telah menolak dokumen. Proses tanda tangan dihentikan.",
    });

    return {
      message: "Dokumen ditolak. Proses tanda tangan dihentikan.",
      documentId,
      reason,
    };
  }
}

export default GroupDocumentSignatureRejectionUseCases;
