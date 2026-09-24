import CommonError from "../../errors/CommonError.js";
import { DocumentStatus } from "../../config/documentConstants.js";   // ← TAMBAH
import { isSameId } from "../../utils/idUtils.js";

export class GroupDocumentSignatureDraftUseCases {
  constructor(context) {
    this.context = context;
  }

  async saveDraft(userId, documentId, signatureData) {
    const ctx = this.context;
    const safeUserId = String(userId);

    ctx._validateSignatureImageUrl(signatureData.signatureImageUrl);

    const document = await ctx.documentRepository.findByIdSimple(documentId);
    if (!document) throw CommonError.NotFound("Dokumen tidak ditemukan.");
    if (!document.currentVersionId) {
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }
    if (document.status !== DocumentStatus.PENDING) {
      throw CommonError.BadRequest("Tanda tangan hanya dapat disimpan untuk dokumen yang sedang menunggu (pending).");
    }

    const signerRequest = await ctx.groupDocumentSignerRepository.findPendingByUserAndDoc(safeUserId, documentId);
    if (!signerRequest) {
      throw CommonError.Forbidden("Anda tidak terdaftar sebagai penanda tangan dokumen ini, atau sudah selesai menandatangani.");
    }

    const existingDraft = await ctx.groupSignatureRepository.findBySignerAndVersion(safeUserId, document.currentVersionId);

    const payload = {
      userId: safeUserId,
      documentVersionId: document.currentVersionId,
      status: "DRAFT",
      method: signatureData.method || "canvas",
      category: signatureData.category || "signing",
      metadata: signatureData.metadata || undefined,
      signatureImageUrl: signatureData.signatureImageUrl,
      positionX: signatureData.positionX,
      positionY: signatureData.positionY,
      pageNumber: signatureData.pageNumber,
      width: signatureData.width || 0,
      height: signatureData.height || 0,
    };

    const result = existingDraft
      ? await ctx.groupSignatureRepository.update(existingDraft.id, payload)
      : await ctx.groupSignatureRepository.create(payload);

    await ctx.groupDocumentSignerRepository.updateSignatureId(documentId, safeUserId, result.id);

    ctx._emitToGroup(document.groupId, "group_document_update", {
      action: "draft_saved",
      documentId,
      userId: safeUserId,
    });

    return result;
  }

  async updateDraftPosition(userId, signatureId, positionData) {
    const ctx = this.context;

    const result = await ctx.groupSignatureRepository.updateConditional({
      id: signatureId,
      signerId: String(userId),
      requireStatus: 'DRAFT',
      data: {
        positionX: positionData.positionX,
        positionY: positionData.positionY,
        width: positionData.width,
        height: positionData.height,
        pageNumber: positionData.pageNumber,
      },
    });

    if (result.count === 0) {
      const existing = await ctx.groupSignatureRepository.findOwnershipById(signatureId);
      if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
      if (!isSameId(existing.signerId, userId)) {
        throw CommonError.Forbidden("Anda tidak memiliki izin mengubah posisi tanda tangan ini.");
      }
      if (existing.status !== "DRAFT" && existing.status !== "draft") {
        throw CommonError.BadRequest("Tanda tangan final tidak dapat diubah posisinya.");
      }
      throw CommonError.BadRequest("Update posisi gagal — silakan refresh halaman.");
    }

    return { id: signatureId, ...positionData };
  }

  async deleteDraft(userId, signatureId) {
    const ctx = this.context;

    const existing = await ctx.groupSignatureRepository.findOwnershipById(signatureId);
    if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
    if (!isSameId(existing.signerId, userId)) {
      throw CommonError.Forbidden("Anda tidak memiliki izin menghapus tanda tangan ini.");
    }
    if (existing.status !== "DRAFT" && existing.status !== "draft") {
      throw CommonError.BadRequest("Tanda tangan final tidak dapat dihapus.");
    }

    const result = await ctx.groupSignatureRepository.delete(signatureId);
    return result && result.count > 0;
  }
}

export default GroupDocumentSignatureDraftUseCases;
