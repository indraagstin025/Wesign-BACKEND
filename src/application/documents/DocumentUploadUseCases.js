import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_LIMITS, DOCUMENT_TYPES } from "../../config/constants.js";

export class DocumentUploadUseCases {
  constructor(context) {
    this.context = context;
  }

  async createDocument(userId, file, title, manualType) {
    const ctx = this.context;
    const { hash, filePath } = await ctx._processDocumentUpload(userId, file);

    const existingVersion = await ctx.versionRepository.findByUserAndHash(userId, hash);
    if (existingVersion) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    const existingTitleDoc = await ctx.documentRepository.findPersonalByTitle(userId, title);
    if (existingTitleDoc) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw DocumentError.DuplicateTitle(title);
    }

    const finalType = manualType || DOCUMENT_TYPES.GENERAL;
    try {
      const created = await ctx.documentRepository.createWithFirstVersion(
        userId,
        title,
        filePath,
        hash,
        finalType,
      );

      await ctx._invalidateDocsListCache(userId);

      return created;
    } catch (err) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw err;
    }
  }
}

export default DocumentUploadUseCases;
