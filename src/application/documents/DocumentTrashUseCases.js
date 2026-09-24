import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_TYPES } from "../../config/constants.js";
import logger from "../../utils/logger.js";

export class DocumentTrashUseCases {
  constructor(context) {
    this.context = context;
  }

  async deleteDocument(documentId, userId, req = null) {
    const ctx = this.context;
    const document = await ctx.documentRepository.findByIdSimple(documentId);
    if (!document) throw DocumentError.NotFound("Dokumen tidak ditemukan.");

    if (String(document.userId) !== String(userId)) {
      throw DocumentError.Forbidden("Hanya pemilik dokumen yang dapat menghapus dokumen ini.");
    }

    await ctx.documentRepository.deleteById(document.id);

    await ctx._invalidateDocsListCache(userId);

    if (ctx.auditService) {
      try {
        await ctx.auditService.log(
          "DELETE_DOCUMENT",
          userId,
          documentId,
          `Menghapus dokumen "${document.title}" (soft delete).`,
          req,
        );
      } catch (err) {
        logger.warn(`[deleteDocument] audit log gagal: ${err?.message}`);
      }
    }

    if (document.groupId) {
      ctx._emitToGroup(document.groupId, "group_document_update", {
        action: "removed_document",
        document: { id: documentId, title: document.title },
        message: `Dokumen "${document.title}" telah dihapus.`,
      });
    }

    return { message: "Dokumen berhasil dihapus." };
  }

  async getMyDeletedDocuments(userId, { page = 1, limit = 10 } = {}) {
    return this.context.documentRepository.findDeleted({ page, limit, userId, scope: "personal" });
  }

  async restoreMyDocument(documentId, userId) {
    const ctx = this.context;
    const doc = await ctx.documentRepository.findDeletedById(documentId);
    if (!doc) throw DocumentError.NotFound("Dokumen tidak ditemukan di trash.");

    if (String(doc.userId) !== String(userId)) {
      throw DocumentError.Forbidden("Anda hanya bisa me-restore dokumen milik sendiri.");
    }

    if (doc.groupId !== null && doc.groupId !== undefined) {
      throw CommonError.BadRequest(
        "Dokumen ini milik grup. Restore dari halaman detail grup.",
      );
    }
    if (doc.type === DOCUMENT_TYPES.PACKAGE_ITEM) {
      throw CommonError.BadRequest(
        "Dokumen ini bagian dari paket. Restore paketnya untuk memulihkan dokumen.",
      );
    }

    const restored = await ctx.documentRepository.restore(documentId);

    await ctx._invalidateDocsListCache(userId);

    return restored;
  }

  async hardDeleteDocument(documentId, userId, req = null) {
    const ctx = this.context;
    const doc = await ctx.documentRepository.findDeletedById(documentId);
    if (!doc) throw DocumentError.NotFound("Dokumen tidak ditemukan di trash.");

    if (String(doc.userId) !== String(userId)) {
      throw DocumentError.Forbidden("Anda hanya bisa menghapus permanen dokumen milik sendiri.");
    }

    if (doc.groupId !== null && doc.groupId !== undefined) {
      throw CommonError.BadRequest(
        "Dokumen ini milik grup. Hapus permanen dari halaman detail grup.",
      );
    }
    if (doc.type === DOCUMENT_TYPES.PACKAGE_ITEM) {
      throw CommonError.BadRequest(
        "Dokumen ini bagian dari paket. Hapus paketnya untuk menghapus dokumen permanen.",
      );
    }

    const versions = await ctx.versionRepository.findAllByDocumentId(documentId);
    const urlsToDelete = [];

    for (const v of versions) {
      if (v.url) urlsToDelete.push(v.url);
      if (v.auditTrailUrl) urlsToDelete.push(v.auditTrailUrl);
    }

    // Tanda tangan personal dan grup mungkin tersimpan sebagai file terpisah atau base64.
    // Jika ada yang menyimpan image url di S3, bisa ditambahkan di sini dengan memanggil repository-nya.

    // N-02: Hapus DB dulu, baru cleanup file. Urutan ini penting —
    // jika hard delete DB gagal, file tetap utuh (tidak ada broken reference).
    await ctx.documentRepository.hardDelete(documentId);

    // N-06: Await cleanup — reliable. Kalau queue tersedia, hanya enqueue.
    await ctx._cleanupUploadedFiles(
      urlsToDelete,
      `hardDeleteDocument:${documentId}`,
    );

    if (ctx.auditService) {
      try {
        await ctx.auditService.log(
          "HARD_DELETE_DOCUMENT",
          userId,
          documentId,
          `Menghapus permanen dokumen "${doc.title}" beserta ${versions.length} versi.`,
          req,
        );
      } catch (err) {
        logger.warn(`[hardDeleteDocument] audit log gagal: ${err?.message}`);
      }
    }

    return { message: "Dokumen berhasil dihapus secara permanen." };
  }
}

export default DocumentTrashUseCases;