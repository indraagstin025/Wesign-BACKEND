import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { USER_ALLOWED_DOCUMENT_TYPES } from "../../config/constants.js";
import { normalizeDocumentTitle } from "../../utils/documentHelpers.js";

const OWNER_ONLY_MESSAGE = "Hanya pemilik dokumen yang dapat melakukan aksi ini.";

export class DocumentMetadataUseCases {
  constructor(context) {
    if (!context?.accessGuard || typeof context.accessGuard.verifyOwnership !== "function") {
      throw CommonError.InternalServerError(
        "[DocumentMetadataUseCases] accessGuard.verifyOwnership wajib tersedia di context. " +
          "Pastikan DocumentUseCases meng-inject DocumentAccessGuard dengan benar."
      );
    }
    this.context = context;
  }

  async updateDocument(documentId, userId, updates) {
    const ctx = this.context;

    // getDocumentById sudah memverifikasi "boleh akses dokumen ini?" (owner/signer/member).
    const document = await ctx.getDocumentById(documentId, userId);

    // Verifikasi tambahan: mutasi metadata HANYA boleh oleh owner.
    // Ini sengaja dobel-check — verifyAccess ≠ verifyOwnership.
    ctx.accessGuard.verifyOwnership(document, userId, OWNER_ONLY_MESSAGE);

    const dataToUpdate = {};

    if (updates?.title) {
      const cleanTitle = normalizeDocumentTitle(updates.title);
      const existingTitleDoc = await ctx.documentRepository.findPersonalByTitle(
        userId,
        cleanTitle,
        { excludeDocumentId: documentId },
      );
      if (existingTitleDoc) throw DocumentError.DuplicateTitle(cleanTitle);
      dataToUpdate.title = cleanTitle;
    }

    if (updates?.type !== undefined) {
      if (!USER_ALLOWED_DOCUMENT_TYPES.includes(updates.type)) {
        throw CommonError.BadRequest(
          `Tipe dokumen '${updates.type}' tidak diizinkan. ` +
            `Gunakan salah satu dari: ${USER_ALLOWED_DOCUMENT_TYPES.join(", ")}.`,
        );
      }
      dataToUpdate.type = updates.type;
    }

    if (!Object.keys(dataToUpdate).length) return document;

    const updated = await ctx.documentRepository.updateMetadata(documentId, dataToUpdate);

    await ctx._invalidateDocsListCache(userId);

    return updated;
  }
}

export default DocumentMetadataUseCases;