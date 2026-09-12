import path from "path";
import crypto from "crypto";
import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_LIMITS, DOCUMENT_TYPES } from "../../config/constants.js";
import logger from "../../utils/logger.js";

export class DocumentUploadUseCases {
  constructor(context) {
    this.context = context;
  }

  /**
   * Menghasilkan Presigned PUT URL untuk upload langsung dari browser ke Backblaze B2.
   * @param {string} userId
   * @param {string} fileName
   * @param {string} [contentType="application/pdf"]
   * @returns {Promise<{ uploadUrl: string, filePath: string }>}
   */
  async getPresignedUrl(userId, fileName, contentType = "application/pdf") {
    const t0 = Date.now();
    if (!fileName || typeof fileName !== "string") {
      throw CommonError.BadRequest("Nama file wajib diisi.");
    }
    const ext = path.extname(fileName).toLowerCase();
    if (ext !== ".pdf") {
      throw CommonError.BadRequest("Hanya file berekstensi .pdf yang diperbolehkan.");
    }

    const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const sanitized = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const filePath = `documents/${userId}/${uniqueSuffix}-${sanitized}`;

    const uploadUrl = await this.context.fileStorage.getPresignedUploadUrl(
      filePath,
      contentType || "application/pdf",
      300
    );

    logger.info(`[Presigned URL] Generated in ${Date.now() - t0}ms for user ${userId} -> ${filePath}`);

    return { uploadUrl, filePath };
  }

  /**
   * Konfirmasi upload langsung: verifikasi keberadaan file di B2 via HeadObject,
   * cek duplikasi, dan simpan record ke database.
   * @param {string} userId
   * @param {{ filePath: string, title: string, type?: string, hash?: string }} payload
   * @returns {Promise<object>} Dokumen yang berhasil dibuat.
   */
  async confirmDirectUpload(userId, { filePath, title, type: manualType, hash = null }) {
    const ctx = this.context;
    const t0 = Date.now();

    if (!filePath || typeof filePath !== "string") {
      throw CommonError.BadRequest("Field 'filePath' wajib diisi.");
    }
    if (!filePath.startsWith(`documents/${userId}/`)) {
      throw CommonError.Forbidden("Akses path dokumen tidak valid.");
    }
    if (!title || typeof title !== "string" || title.trim().length === 0) {
      throw CommonError.BadRequest("Judul dokumen wajib diisi.");
    }

    // 1. Verifikasi fisik file di Backblaze B2 via HeadObject (ringan, 0 byte download)
    const tHead = Date.now();
    const fileCheck = await ctx.fileStorage.checkFileExists(filePath);
    const headDuration = Date.now() - tHead;

    if (!fileCheck.exists) {
      throw CommonError.BadRequest("File dokumen belum terunggah ke penyimpanan cloud.");
    }

    // 2. Cek ukuran file tidak melebihi batas
    if (fileCheck.contentLength && fileCheck.contentLength > DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE) {
      await ctx._safeDeleteUploadedFile(filePath);
      const labelMb = Math.round(DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE / (1024 * 1024));
      throw CommonError.BadRequest(`Ukuran file melebihi batas maksimal (${labelMb} MB).`);
    }

    // 3. Cek duplikasi hash jika dikirimkan oleh frontend
    const effectiveHash = hash || fileCheck.etag?.replace(/"/g, "") || null;
    if (effectiveHash) {
      const existingVersion = await ctx.versionRepository.findByUserAndHash(userId, effectiveHash);
      if (existingVersion) {
        await ctx._safeDeleteUploadedFile(filePath);
        throw DocumentError.AlreadyExists();
      }
    }

    // 4. Cek duplikasi judul
    const existingTitleDoc = await ctx.documentRepository.findPersonalByTitle(userId, title.trim());
    if (existingTitleDoc) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw DocumentError.DuplicateTitle(title.trim());
    }

    // 5. Simpan ke database
    const finalType = manualType || DOCUMENT_TYPES.GENERAL;
    try {
      const tDb = Date.now();
      const created = await ctx.documentRepository.createWithFirstVersion(
        userId,
        title.trim(),
        filePath,
        effectiveHash,
        finalType,
      );
      const dbDuration = Date.now() - tDb;

      await ctx._invalidateDocsListCache(userId);

      logger.info(
        `[DirectUpload Confirm] Dokumen #${created.id} selesai dalam ${Date.now() - t0}ms (B2 HeadObject: ${headDuration}ms | DB Write: ${dbDuration}ms)`
      );

      return created;
    } catch (err) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw err;
    }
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

