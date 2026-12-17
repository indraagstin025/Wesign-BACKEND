import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DocumentStatus, GroupRole } from "../../config/documentConstants.js";
import { isSameId } from "../../utils/idUtils.js";
import logger from "../../utils/logger.js";

export class DocumentVersionUseCases {
  constructor(context) {
    this.context = context;
  }

  /**
   * Audit-Document K-01: Mutasi versi (hapus/rollback) membutuhkan hak
   * kepemilikan (dokumen personal) atau admin grup / uploader aktif (dokumen grup),
   * BUKAN sekadar akses baca (`_verifyAccess`).
   */
  async _assertCanMutateVersion(document, userId, errorMessage) {
    const ctx = this.context;

    if (!document.groupId) {
      if (!isSameId(document.userId, userId)) {
        throw DocumentError.Forbidden(errorMessage);
      }
      return;
    }

    // Dokumen grup: harus anggota aktif grup DAN (admin_group atau pemilik/uploader)
    if (ctx.groupMemberRepository?.findByGroupAndUser) {
      const member = await ctx.groupMemberRepository.findByGroupAndUser(document.groupId, userId);
      if (!member) {
        throw DocumentError.Forbidden(errorMessage);
      }
      if (member.role === GroupRole.ADMIN || isSameId(document.userId, userId)) {
        return;
      }
      throw DocumentError.Forbidden(errorMessage);
    }

    if (!isSameId(document.userId, userId)) {
      throw DocumentError.Forbidden(errorMessage);
    }
  }

  async deleteVersion(documentId, versionId, userId, req = null) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    await this._assertCanMutateVersion(
      document,
      userId,
      "Anda tidak memiliki izin menghapus versi ini.",
    );

    // Audit-Document H-03: Immutability dokumen final/sedang finalisasi
    if (
      document.status === DocumentStatus.COMPLETED ||
      document.status === DocumentStatus.FINALIZING
    ) {
      throw CommonError.BadRequest(
        "Versi dari dokumen yang sudah final atau sedang difinalisasi tidak dapat dihapus.",
      );
    }

    const version = await ctx.versionRepository.findMetadataById(versionId);
    // D-06: Perbandingan ID aman tipe data
    if (!version || !isSameId(version.documentId, documentId)) {
      throw DocumentError.InvalidVersion(versionId, documentId);
    }

    if (version.signedFileHash || version.auditTrailUrl) {
      throw CommonError.BadRequest(
        "Versi dokumen yang sudah bertanda tangan kriptografis tidak dapat dihapus.",
      );
    }

    if (isSameId(document.currentVersionId, versionId)) {
      throw DocumentError.DeleteActiveVersionFailed();
    }
    const totalVersions = await ctx.versionRepository.countByDocumentId(documentId);
    if (totalVersions <= 1) {
      throw CommonError.BadRequest(
        "Tidak dapat menghapus versi terakhir. Hapus dokumen secara keseluruhan jika tidak diperlukan.",
      );
    }

    // D-02: Hapus data versi di DB terlebih dahulu sebelum menghapus file fisik di B2.
    // Mencegah data loss / broken reference jika operasi database gagal.
    await ctx.versionRepository.deleteById(versionId);

    // N-06: Cleanup file reliable — await, bukan fire-and-forget.
    if (version.url) {
      await ctx._cleanupUploadedFiles(
        [version.url],
        `deleteVersion:${versionId}`,
      );
    }

    if (ctx.auditService) {
      try {
        await ctx.auditService.log(
          "DELETE_VERSION",
          userId,
          documentId,
          `Menghapus versi ${versionId} dari dokumen "${document.title}".`,
          req,
        );
      } catch (err) {
        logger.warn(`[deleteVersion] audit log gagal: ${err?.message}`);
      }
    }

    return { message: "Versi dokumen berhasil dihapus." };
  }

  async useOldVersion(documentId, versionId, userId, req = null) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    await this._assertCanMutateVersion(
      document,
      userId,
      "Anda tidak memiliki akses membatalkan dokumen ini.",
    );

    // Audit-Document H-03: Immutability dokumen final/sedang finalisasi
    if (
      document.status === DocumentStatus.COMPLETED ||
      document.status === DocumentStatus.FINALIZING
    ) {
      throw CommonError.BadRequest(
        "Dokumen yang sudah final atau sedang difinalisasi tidak dapat di-rollback.",
      );
    }

    const allVersions = await ctx.versionRepository.findRollbackCandidatesByDocumentId(documentId);

    // D-06: isSameId untuk konsistensi perbandingan ID
    if (allVersions.length === 0 || !isSameId(allVersions[0].id, versionId)) {
      throw CommonError.BadRequest("Hanya dapat melakukan rollback ke versi Asli (V1).");
    }

    const versionsToRemove = allVersions.slice(1);
    const removedVersionIds = versionsToRemove.map((v) => v.id);

    const { updatedDoc, removedFileUrls } = await ctx.documentRepository.rollbackToVersion(
      documentId,
      { targetVersionId: versionId, removedVersionIds },
    );

    // N-06: Await cleanup — reliable. Kalau queue tersedia, hanya enqueue.
    // Kalau tidak, inline cleanup (response sedikit lebih lambat tapi aman).
    await ctx._cleanupUploadedFiles(
      removedFileUrls,
      `useOldVersion:${documentId}`,
    );

    await ctx._invalidateDocsListCache(userId);
    if (document.userId && !isSameId(document.userId, userId)) {
      await ctx._invalidateDocsListCache(document.userId);
    }

    if (ctx.auditService) {
      try {
        await ctx.auditService.log(
          "ROLLBACK_DOCUMENT_VERSION",
          userId,
          documentId,
          `Rollback dokumen "${document.title || documentId}" ke versi asli (V1). ` +
          `${removedVersionIds.length} versi turunan dihapus.`,
          req,
        );
      } catch (err) {
        logger.warn(`[Warning] Gagal mencatat audit ROLLBACK_DOCUMENT_VERSION: ${err.message}`);
      }
    }

    if (updatedDoc.groupId) {
      ctx._emitToGroup(updatedDoc.groupId, "group_document_update", {
        action: "rollback_version",
        documentId: updatedDoc.id,
        message: `Dokumen "${document.title || updatedDoc.id}" dikembalikan ke versi V1.`,
        actorId: userId,
      });
    }

    return updatedDoc;
  }
}

export default DocumentVersionUseCases;