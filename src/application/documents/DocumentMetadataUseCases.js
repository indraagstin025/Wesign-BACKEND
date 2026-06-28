import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { USER_ALLOWED_DOCUMENT_TYPES } from "../../config/constants.js";

export class DocumentMetadataUseCases {
  constructor(context) {
    this.context = context;
  }

  async updateDocument(documentId, userId, updates) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    const dataToUpdate = {};

    if (updates?.title) {
      const existingTitleDoc = await ctx.documentRepository.findPersonalByTitle(
        userId,
        updates.title,
        { excludeDocumentId: documentId },
      );
      if (existingTitleDoc) throw DocumentError.DuplicateTitle(updates.title);
      dataToUpdate.title = updates.title;
    }

    if (updates?.type !== undefined) {
      if (!USER_ALLOWED_DOCUMENT_TYPES.includes(updates.type)) {
        throw CommonError.BadRequest(
          `Tipe dokumen '${updates.type}' tidak diizinkan. Gunakan salah satu dari: ${USER_ALLOWED_DOCUMENT_TYPES.join(", ")}.`,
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
