import path from "node:path";
import crypto from "node:crypto";
import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_LIMITS, DOCUMENT_TYPES } from "../../config/constants.js";
import { assertSafeUserDocumentPath } from "../../utils/fileUtils.js";
import { normalizeDocumentTitle } from "../../utils/documentHelpers.js";
import { verifyDirectUploadedPdf } from "../../infrastructure/upload/verifyDirectUploadedPdf.js";
import logger from "../../utils/logger.js";

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

/**
 * Validasi & normalisasi hash SHA256 dari frontend.
 *
 * D-08: Hash WAJIB dikirim frontend. Kita TIDAK lagi fallback ke ETag B2
 * karena ETag B2 bukan checksum kriptografis dan bisa berbeda format antar
 * objek (single-part vs multipart). Kalau kita simpan ETag sebagai `hash`,
 * dedup antar jalur upload (createDocument vs confirmDirectUpload) tidak akan
 * pernah cocok, dan audit trail jadi misleading.
 *
 * @param {string} hash
 * @returns {string} hash lowercase
 * @throws {CommonError.BadRequest}
 */
const assertValidSha256Hex = (hash) => {
  if (typeof hash !== "string" || hash.trim().length === 0) {
    throw CommonError.BadRequest(
      "Field 'hash' wajib diisi (SHA-256 checksum dari file yang di-upload)."
    );
  }

  const normalized = hash.trim().toLowerCase();

  if (!SHA256_HEX_REGEX.test(normalized)) {
    throw CommonError.BadRequest(
      "Field 'hash' tidak valid. Harus berupa hex SHA-256 (64 karakter)."
    );
  }

  return normalized;
};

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
    if (contentType && contentType !== "application/pdf") {
      throw CommonError.BadRequest("Content-Type harus 'application/pdf'.");
    }

    const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const sanitized = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const filePath = `documents/${userId}/${uniqueSuffix}-${sanitized}`;

    const uploadUrl = await this.context.fileStorage.getPresignedUploadUrl(
      filePath,
      "application/pdf",
      300
    );

    logger.info(`[Presigned URL] Generated in ${Date.now() - t0}ms for user ${userId} -> ${filePath}`);

    return { uploadUrl, filePath };
  }

  /**
   * Konfirmasi upload langsung: verifikasi keberadaan file di B2 via HeadObject,
   * cek duplikasi, dan simpan record ke database.
   *
   * @param {string} userId
   * @param {{ filePath: string, title: string, type?: string, hash: string }} payload
   *   `hash` WAJIB: SHA-256 hex (64 karakter). Tidak ada fallback ke ETag (D-08).
   * @returns {Promise<object>} Dokumen yang berhasil dibuat.
   */
  async confirmDirectUpload(userId, { filePath, title, type: manualType, hash }) {
    const ctx = this.context;
    const t0 = Date.now();

    // D-01: Validasi path traversal secara ketat via fileUtils
    assertSafeUserDocumentPath(filePath, userId);

    // D-13: Normalisasi dan validasi judul dokumen secara terpusat
    const cleanTitle = normalizeDocumentTitle(title);

    // D-08: Hash WAJIB valid — tidak ada fallback ke ETag B2
    const effectiveHash = assertValidSha256Hex(hash);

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

    // 2b. Audit-Document H-02: Validasi magic bytes PDF & SHA-256 authoritative server-side
    let verifiedHash = effectiveHash;
    try {
      const verified = await verifyDirectUploadedPdf({
        fileStorage: ctx.fileStorage,
        filePath,
        maxFileSize: DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE,
        clientHash: effectiveHash,
      });
      if (verified.hash) verifiedHash = verified.hash;
    } catch (verifyErr) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw verifyErr;
    }

    // 3. Cek duplikasi hash (SHA-256, konsisten dengan createDocument)
    const existingVersion = await ctx.versionRepository.findByUserAndHash(userId, verifiedHash);
    if (existingVersion) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    // 4. Cek duplikasi judul
    const existingTitleDoc = await ctx.documentRepository.findPersonalByTitle(userId, cleanTitle);
    if (existingTitleDoc) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw DocumentError.DuplicateTitle(cleanTitle);
    }

    // 5. Simpan ke database
    const finalType = manualType || DOCUMENT_TYPES.GENERAL;
    try {
      const tDb = Date.now();
      const created = await ctx.documentRepository.createWithFirstVersion(
        userId,
        cleanTitle,
        filePath,
        verifiedHash,
        finalType,
      );
      const dbDuration = Date.now() - tDb;

      await ctx._invalidateDocsListCache(userId);

      logger.info(
        `[DirectUpload Confirm] Dokumen #${created.id} selesai dalam ${Date.now() - t0}ms ` +
          `(B2 HeadObject: ${headDuration}ms | DB Write: ${dbDuration}ms)`
      );

      return created;
    } catch (err) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw err;
    }
  }

  async createDocument(userId, file, title, manualType) {
    const ctx = this.context;
    // D-13: Normalisasi judul konsisten di kedua jalur upload
    const cleanTitle = normalizeDocumentTitle(title);

    const { hash, filePath } = await ctx._processDocumentUpload(userId, file);

    // Konsisten dengan confirmDirectUpload: hash dari pipeline sudah SHA-256,
    // tapi tetap divalidasi untuk defense-in-depth.
    const effectiveHash = assertValidSha256Hex(hash);

    const existingVersion = await ctx.versionRepository.findByUserAndHash(userId, effectiveHash);
    if (existingVersion) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    const existingTitleDoc = await ctx.documentRepository.findPersonalByTitle(userId, cleanTitle);
    if (existingTitleDoc) {
      await ctx._safeDeleteUploadedFile(filePath);
      throw DocumentError.DuplicateTitle(cleanTitle);
    }

    const finalType = manualType || DOCUMENT_TYPES.GENERAL;
    try {
      const created = await ctx.documentRepository.createWithFirstVersion(
        userId,
        cleanTitle,
        filePath,
        effectiveHash,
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