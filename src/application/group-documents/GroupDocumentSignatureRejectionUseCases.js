import CommonError from "../../errors/CommonError.js";
import { DocumentStatus } from "../../config/documentConstants.js"; 

export class GroupDocumentSignatureRejectionUseCases {
  constructor(context) {
    this.context = context;
  }

  async rejectDocument(userId, documentId, reason = null) {
    const ctx = this.context;
    const safeUserId = String(userId);

    const document = await ctx.documentRepository.findByIdSimple(documentId);
    if (!document) throw CommonError.NotFound("Dokumen tidak ditemukan.");
 if (document.status !== DocumentStatus.PENDING) {
      throw CommonError.BadRequest("Dokumen tidak dalam status pending — tidak bisa ditolak.");
    }

    if (!document.groupId) {
      throw CommonError.BadRequest("Dokumen ini bukan dokumen grup.");
    }
    const signerRequest = await ctx.groupDocumentSignerRepository.findPendingByUserAndDoc(safeUserId, documentId);
    const member = await ctx.groupMemberRepository.findByGroupAndUser(document.groupId, safeUserId);
    const isAdmin = member?.role === "admin_group";

    if (!signerRequest && !isAdmin) {
      throw CommonError.Forbidden("Hanya penanda tangan yang ditugaskan atau admin grup yang dapat menolak dokumen.");
    }

    if (signerRequest) {
      await ctx.groupDocumentSignerRepository.updateStatusToRejected(documentId, safeUserId, reason);
      await ctx.groupSignatureRepository.deleteDrafts(documentId, safeUserId);
    }

    await ctx.documentRepository.update(documentId, { status: DocumentStatus.DRAFT });

    if (ctx._invalidateGroupDocumentMutationCache) {
      await ctx._invalidateGroupDocumentMutationCache(document.groupId);
    }

    ctx._emitToGroup(document.groupId, "group_document_update", {
      action: "signature_rejected",
      documentId,
      actorId: safeUserId,
      reason: reason || null,
      message: isAdmin
        ? "Admin telah menolak dokumen. Proses tanda tangan dihentikan."
        : "Penanda tangan telah menolak dokumen. Proses tanda tangan dihentikan.",
    });

    return {
      message: isAdmin
        ? "Dokumen ditolak. Proses tanda tangan dihentikan."
        : "Penolakan tanda tangan berhasil dicatat.",
      documentId,
      reason,
    };
  }
}

export default GroupDocumentSignatureRejectionUseCases;
