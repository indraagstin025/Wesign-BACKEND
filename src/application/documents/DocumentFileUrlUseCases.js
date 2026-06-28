import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { SIGNED_URL_TTL_SECONDS } from "../../config/constants.js";
import { sanitizeFilename } from "../../utils/fileUtils.js";
import { cacheAside } from "../../lib/cache.js";

export class DocumentFileUrlUseCases {
  constructor(context) {
    this.context = context;
  }

  async getDocumentFileUrl(documentId, userId, isDownload = false) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    if (!document.currentVersionId || !document.currentVersion) {
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }

    const customFilename = isDownload ? sanitizeFilename(document.title) : null;
    return ctx.fileStorage.getSignedUrl(
      document.currentVersion.url,
      SIGNED_URL_TTL_SECONDS,
      customFilename,
    );
  }

  async getVersionFileUrl(documentId, versionId, userId, isDownload = false) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    const version = await ctx.versionRepository.findMetadataById(versionId);

    if (!version || version.documentId !== documentId) {
      throw DocumentError.InvalidVersion(versionId, documentId);
    }

    let customFilename = null;
    if (isDownload) {
      const vNum = version.versionNumber || "vX";
      customFilename = sanitizeFilename(`signed-${document.title}-v${vNum}`);
    }

    return ctx.fileStorage.getSignedUrl(version.url, SIGNED_URL_TTL_SECONDS, customFilename);
  }

  async getDocumentFilePath(documentId, userId) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    if (!document.currentVersionId) {
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }

    const version = await ctx.versionRepository.findMetadataById(document.currentVersionId);
    if (!version) throw DocumentError.InvalidVersion(document.currentVersionId, documentId);

    return version.url;
  }

  async getAuditTrailUrl(documentId, userId) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    const auditTrailPath = document.currentVersion?.auditTrailUrl;

    if (!auditTrailPath) {
      throw CommonError.NotFound("Audit trail tidak tersedia untuk dokumen ini.");
    }

    return cacheAside(
      `signurl:audit:${auditTrailPath}`,
      () => ctx.fileStorage.getSignedUrl(auditTrailPath, 3600),
      30 * 60,
    );
  }
}

export default DocumentFileUrlUseCases;
