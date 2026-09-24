import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { SIGNED_URL_TTL_SECONDS } from "../../config/constants.js";
import { CacheTTL, CacheKeyPrefix } from "../../config/documentConstants.js";
import { sanitizeFilename } from "../../utils/fileUtils.js";
import { isSameId } from "../../utils/idUtils.js";
import { cacheAside } from "../../lib/cache.js";

/**
 * N-07: Helper untuk membangun cache key audit trail URL secara konsisten.
 * Prefix terpusat di `CacheKeyPrefix` agar bisa di-invalidate via pattern.
 */
const auditUrlCacheKey = (auditTrailPath) =>
  `${CacheKeyPrefix.SIGNED_URL_AUDIT}:${auditTrailPath}`;

export class DocumentFileUrlUseCases {
  constructor(context) {
    this.context = context;
  }

  /**
   * Menemukan versi aktif dokumen secara konsisten (D-07).
   * Mencegah bug asumsi properti relasi currentVersion yang belum di-load.
   *
   * @param {object} document
   * @returns {Promise<object>}
   */
  async _resolveCurrentVersion(document) {
    if (!document) {
      throw CommonError.BadRequest("Dokumen tidak ditemukan.");
    }

    // Jika currentVersion sudah ada di objek document (mis. dari eager include atau mock), gunakan itu
    if (document.currentVersion) {
      return document.currentVersion;
    }

    if (!document.currentVersionId) {
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }

    const version = await this.context.versionRepository.findMetadataById(document.currentVersionId);
    if (!version) {
      throw DocumentError.InvalidVersion(document.currentVersionId, document.id);
    }
    return version;
  }

  async getDocumentFileUrl(documentId, userId, isDownload = false) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    // D-07: Resolve current version secara seragam
    const currentVersion = await this._resolveCurrentVersion(document);

    const customFilename = isDownload ? sanitizeFilename(document.title) : null;
    return ctx.fileStorage.getSignedUrl(
      currentVersion.url,
      SIGNED_URL_TTL_SECONDS,
      customFilename,
    );
  }

  async getVersionFileUrl(documentId, versionId, userId, isDownload = false) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    const version = await ctx.versionRepository.findMetadataById(versionId);

    // D-06: Perbandingan ID yang aman dari perbedaan tipe data
    if (!version || !isSameId(version.documentId, documentId)) {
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
    // D-07: Resolve current version secara seragam
    const version = await this._resolveCurrentVersion(document);
    return version.url;
  }

  async getAuditTrailUrl(documentId, userId) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);
    // D-07: Resolve current version secara seragam
    const version = await this._resolveCurrentVersion(document);
    const auditTrailPath = version?.auditTrailUrl;

    if (!auditTrailPath) {
      throw CommonError.NotFound("Audit trail tidak tersedia untuk dokumen ini.");
    }

    // N-07: TTL signed URL dari konstanta, bukan hardcode `3600`.
    // N-07: TTL cache dari konstanta `CacheTTL.AUDIT_URL_SECONDS`, bukan `30 * 60`.
    return cacheAside(
      auditUrlCacheKey(auditTrailPath),
      () => ctx.fileStorage.getSignedUrl(auditTrailPath, CacheTTL.SIGNED_URL_SECONDS),
      CacheTTL.AUDIT_URL_SECONDS,
    );
  }
}

export default DocumentFileUrlUseCases;