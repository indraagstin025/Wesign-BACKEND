import path from "node:path";
import crypto from "node:crypto";
import CommonError from "../../errors/CommonError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { DocumentAccessGuard } from "../../domain/DocumentAccessGuard.js";
import { FileUploadPipeline } from "../../infrastructure/upload/FileUploadPipeline.js";
import { StorageCleaner } from "../../infrastructure/storage/StorageCleaner.js";
import { Hasher } from "../../infrastructure/hashing/Hasher.js";
import { verifyDirectUploadedPdf } from "../../infrastructure/upload/verifyDirectUploadedPdf.js";
import { assertSafeUserDocumentPath } from "../../utils/fileUtils.js";
import { logMemoryUsage } from "../../utils/memoryLogger.js";
import logger from "../../utils/logger.js";

const DEFAULT_UPLOAD_CONCURRENCY = 4;

const resolveUploadConcurrency = (value = process.env.UPLOAD_CONCURRENCY) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_UPLOAD_CONCURRENCY;
  return parsed;
};

const allSettledWithConcurrency = async (items, concurrency, mapper) => {
  const results = new Array(items.length);
  let nextIndex = 0;

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        try {
          results[currentIndex] = {
            status: "fulfilled",
            value: await mapper(items[currentIndex], currentIndex),
          };
        } catch (reason) {
          results[currentIndex] = { status: "rejected", reason };
        }
      }
    }
  );

  await Promise.all(workers);
  return results;
};

/**
 * Upload-related use cases for packages.
 * Handles createPackageMultiUpload, upload validation, hash dedup, and cleanup.
 */
export class PackageUploadUseCases {
  /**
   * @param {object} deps
   * @param {object} deps.documentRepository
   * @param {object} deps.packageRepository
   * @param {object} deps.fileStorage
   * @param {object} [deps.uploadPipeline]
   * @param {object} [deps.storageCleaner]
   * @param {object} [deps.accessGuard]
   * @param {object} [deps.hasher]
   * @param {number} [deps.uploadConcurrency]
   */
  constructor({
    documentRepository,
    packageRepository,
    fileStorage,
    uploadPipeline = null,
    storageCleaner = null,
    accessGuard = null,
    hasher = null,
    uploadConcurrency = null,
  } = {}) {
    if (!documentRepository || !packageRepository || !fileStorage) {
      throw CommonError.InternalServerError("PackageUploadUseCases: documentRepository, packageRepository, dan fileStorage wajib diberikan.");
    }

    this.documentRepository = documentRepository;
    this.packageRepository = packageRepository;
    this.fileStorage = fileStorage;
    this.uploadPipeline = uploadPipeline || new FileUploadPipeline({
      fileStorage,
      maxFileSize: DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE,
    });
    this.storageCleaner = storageCleaner || new StorageCleaner({ fileStorage });
    this.accessGuard = accessGuard || new DocumentAccessGuard();
    this.hasher = hasher || new Hasher();
    this.uploadConcurrency = resolveUploadConcurrency(uploadConcurrency);
  }

  async _processDocumentUpload(userId, file) {
    return this.uploadPipeline.upload(userId, file);
  }

  async _safeDeleteUploadedFile(filePath) {
    return this.storageCleaner.safeDelete(filePath);
  }

  _validatePackageUploadFiles(files) {
    if (!Array.isArray(files) || files.length === 0) {
      throw CommonError.BadRequest("Daftar dokumen paket tidak boleh kosong.");
    }

    const limit = DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS;
    if (files.length > limit) {
      throw CommonError.BadRequest(`Terlalu banyak dokumen dalam satu paket. Maksimal ${limit} file.`);
    }

    const seenHashes = new Map();
    for (const file of files) {
      if (!file?.buffer || file.size === 0) {
        throw CommonError.BadRequest("Salah satu file dokumen tidak valid atau kosong.");
      }

      const hash = this.hasher.sha256Hex(file.buffer);
      const firstFileName = seenHashes.get(hash);
      if (firstFileName) {
        throw CommonError.BadRequest(
          `File duplikat dalam paket: "${file.originalname}" memiliki konten yang sama dengan "${firstFileName}".`
        );
      }
      seenHashes.set(hash, file.originalname);
    }
  }

  async _cleanupUploadedPackageFiles(uploadedPaths) {
    for (const path of uploadedPaths) {
      await this._safeDeleteUploadedFile(path);
    }
  }

  async _cleanupPackageUploadDocuments(uploaded) {
    for (const item of uploaded) {
      try {
        await this.documentRepository.update(item.documentId, { currentVersionId: null });
        await this.documentRepository.deleteById(item.documentId);
      } catch (cleanupErr) {
        logger.warn(`[PackageUpload] cleanup orphan doc gagal (${item.documentId}): ${cleanupErr.message}`);
      }
    }
  }

  async verifyAccess(document, userId, errorMessage) {
    return this.accessGuard.verifyAccess(document, userId, errorMessage);
  }

  /**
   * Membuat paket sekaligus mengunggah file-file baru secara bulk.
   *
   * Strategi: PARTIAL SUCCESS
   * File yang valid tetap tersimpan dan dimasukkan ke paket. File yang gagal
   * validasi (encrypted, image-only, size, dll) dilaporkan per-file ke caller.
   * Paket hanya dibuat jika minimal 1 file berhasil.
   *
   * Response shape:
   *   { package, uploaded: [...], failed: [...], status: "success"|"partial_success" }
   */
  async createPackageMultiUpload(userId, title, label, files) {
    const uploadStartMemory = logMemoryUsage("package.upload.start", {
      userId,
      fileCount: files?.length || 0,
      totalUploadBytes: (files || []).reduce(
        (sum, file) => sum + (file.size || file.buffer?.length || 0),
        0
      ),
    });

    this._validatePackageUploadFiles(files);

    const uploaded = [];
    const failed = [];
    const uploadedPaths = [];

    const processFile = async (file) => {
      const fileName = file.originalname;
      const fileStartMemory = logMemoryUsage("package.upload.file.start", {
        userId,
        fileName,
        fileBytes: file.size || file.buffer?.length || 0,
      });

      let hash, filePath;
      try {
        ({ hash, filePath } = await this._processDocumentUpload(userId, file));
        uploadedPaths.push(filePath);
      } catch (err) {
        failed.push({
          fileName,
          reason: err.message,
          code: err.errorCode || err.code || "VALIDATION_ERROR",
        });
        logMemoryUsage("package.upload.file.failed-validation", {
          userId,
          fileName,
          reason: err.message,
        }, fileStartMemory);
        return;
      }

      try {
        const document = await this.documentRepository.createWithFirstVersion(
          userId,
          fileName,
          filePath,
          hash,
          "PackageItem"
        );
        uploaded.push({
          fileName,
          documentId: document.id,
          versionId: document.currentVersionId,
        });
      } catch (err) {
        await this._safeDeleteUploadedFile(filePath);
        const idx = uploadedPaths.indexOf(filePath);
        if (idx !== -1) uploadedPaths.splice(idx, 1);
        failed.push({
          fileName,
          reason: err.message,
          code: err.errorCode || err.code || "DB_ERROR",
        });
      } finally {
        logMemoryUsage("package.upload.file.end", {
          userId,
          fileName,
          uploaded: uploaded.some((item) => item.fileName === fileName),
        }, fileStartMemory);
      }
    };

    await allSettledWithConcurrency(files, this.uploadConcurrency, processFile);

    if (uploaded.length === 0) {
      await this._cleanupUploadedPackageFiles(uploadedPaths);
      throw CommonError.BadRequest(
        `Semua file gagal divalidasi. Tidak ada dokumen yang bisa disimpan.`,
        { errors: failed }
      );
    }

    const docVersionIds = uploaded.map((u) => u.versionId);

    let pkg;
    try {
      pkg = await this.packageRepository.createPackageWithDocuments(
        userId,
        title || "Paket Multi-Upload",
        label || "General",
        docVersionIds
      );
    } catch (err) {
      await this._cleanupPackageUploadDocuments(uploaded);
      await this._cleanupUploadedPackageFiles(uploadedPaths);
      throw err;
    }

    const status = failed.length === 0 ? "success" : "partial_success";

    const response = {
      package: pkg,
      uploaded,
      failed,
      status,
      summary: {
        total: files.length,
        success: uploaded.length,
        failed: failed.length,
      },
    };

    logMemoryUsage("package.upload.end", {
      userId,
      packageId: pkg?.id,
      fileCount: files.length,
      uploadedCount: uploaded.length,
      failedCount: failed.length,
    }, uploadStartMemory);

    return response;
  }

  /**
   * @description Generate batch presigned upload URLs untuk direct upload (HTTP PUT) dokumen paket ke Backblaze B2.
   * @param {string} userId
   * @param {Array<{ fileName: string, contentType?: string }>} files
   * @returns {Promise<{ items: Array<{ fileName: string, filePath: string, uploadUrl: string }> }>}
   */
  async getBatchPresignedUrls(userId, files) {
    if (!Array.isArray(files) || files.length === 0) {
      throw CommonError.BadRequest("Daftar dokumen paket tidak boleh kosong.");
    }

    const limit = DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS;
    if (files.length > limit) {
      throw CommonError.BadRequest(`Terlalu banyak dokumen dalam satu paket. Maksimal ${limit} file.`);
    }

    const itemsToPresign = [];
    for (const f of files) {
      if (!f.fileName || typeof f.fileName !== "string") {
        throw CommonError.BadRequest("Setiap file harus memiliki nama file ('fileName') yang valid.");
      }
      const ext = path.extname(f.fileName).toLowerCase();
      if (ext !== ".pdf") {
        throw CommonError.BadRequest(`File '${f.fileName}' tidak didukung. Hanya file PDF yang diperbolehkan.`);
      }
      if (f.contentType && f.contentType !== "application/pdf") {
        throw CommonError.BadRequest(`File '${f.fileName}' harus memiliki Content-Type 'application/pdf'.`);
      }

      const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
      const sanitized = f.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const filePath = `documents/${userId}/${uniqueSuffix}-${sanitized}`;

      itemsToPresign.push({
        fileName: f.fileName,
        filePath,
        contentType: "application/pdf",
      });
    }

    const presignedUrls = await this.fileStorage.getBatchPresignedUploadUrls(
      itemsToPresign.map((item) => ({
        filePath: item.filePath,
        contentType: item.contentType,
      })),
      300
    );

    const resultItems = itemsToPresign.map((item, idx) => ({
      fileName: item.fileName,
      filePath: item.filePath,
      uploadUrl: presignedUrls[idx].uploadUrl,
    }));

    return { items: resultItems };
  }

  /**
   * @description Konfirmasi direct upload untuk batch paket dokumen.
   * Melakukan verifikasi fisik di B2 via HeadObject (0 byte body transfer),
   * mencatat metadata ke database, dan membuat paket.
   * @param {string} userId
   * @param {{ title?: string, label?: string, documents: Array<{ fileName: string, filePath: string, hash?: string }> }} payload
   * @returns {Promise<object>}
   */
  async confirmPackageDirectUpload(userId, { title, label, documents }) {
    if (!Array.isArray(documents) || documents.length === 0) {
      throw CommonError.BadRequest("Daftar dokumen paket tidak boleh kosong.");
    }

    const limit = DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS;
    if (documents.length > limit) {
      throw CommonError.BadRequest(`Terlalu banyak dokumen dalam satu paket. Maksimal ${limit} file.`);
    }

    const uploaded = [];
    const failed = [];
    const uploadedPaths = [];

    for (const doc of documents) {
      const fileName = doc.fileName;
      const filePath = doc.filePath;

      try {
        assertSafeUserDocumentPath(filePath, userId);
      } catch {
        failed.push({
          fileName: fileName || "unknown",
          reason: "Path dokumen tidak valid atau di luar hak akses pengguna.",
          code: "FORBIDDEN_PATH",
        });
        continue;
      }

      try {
        // 1. Verifikasi fisik keberadaan file di Backblaze B2 (HeadObject, 0 byte download)
        const fileCheck = await this.fileStorage.checkFileExists(filePath);
        if (!fileCheck.exists) {
          failed.push({
            fileName,
            reason: "File belum terunggah ke penyimpanan cloud.",
            code: "FILE_NOT_FOUND",
          });
          continue;
        }

        // 2. Cek ukuran file
        if (fileCheck.contentLength && fileCheck.contentLength > DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE) {
          await this._safeDeleteUploadedFile(filePath);
          const labelMb = Math.round(DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE / (1024 * 1024));
          failed.push({
            fileName,
            reason: `Ukuran file melebihi batas maksimal (${labelMb} MB).`,
            code: "FILE_TOO_LARGE",
          });
          continue;
        }

        // 2b. Audit-PackageDocument H-03: Validasi magic bytes PDF & SHA-256 authoritative server-side
        let effectiveHash = doc.hash || fileCheck.etag?.replaceAll('"', "") || null;
        const verified = await verifyDirectUploadedPdf({
          fileStorage: this.fileStorage,
          filePath,
          maxFileSize: DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE,
          clientHash: doc.hash || null,
        });
        if (verified.verifiedServerSide && verified.hash) {
          effectiveHash = verified.hash;
        }

        // 3. Simpan record dokumen ke database
        const createdDoc = await this.documentRepository.createWithFirstVersion(
          userId,
          fileName,
          filePath,
          effectiveHash,
          "PackageItem"
        );

        uploadedPaths.push(filePath);
        uploaded.push({
          fileName,
          documentId: createdDoc.id,
          versionId: createdDoc.currentVersionId,
        });
      } catch (err) {
        await this._safeDeleteUploadedFile(filePath);
        const idx = uploadedPaths.indexOf(filePath);
        if (idx !== -1) uploadedPaths.splice(idx, 1);
        failed.push({
          fileName,
          reason: err.message,
          code: err.errorCode || err.code || "DB_ERROR",
        });
      }
    }

    if (uploaded.length === 0) {
      await this._cleanupUploadedPackageFiles(uploadedPaths);
      throw CommonError.BadRequest(
        "Semua file dokumen gagal diverifikasi atau disimpan.",
        { errors: failed }
      );
    }

    const docVersionIds = uploaded.map((u) => u.versionId);

    let pkg;
    try {
      pkg = await this.packageRepository.createPackageWithDocuments(
        userId,
        title || "Paket Multi-Upload",
        label || "General",
        docVersionIds
      );
    } catch (err) {
      await this._cleanupPackageUploadDocuments(uploaded);
      await this._cleanupUploadedPackageFiles(uploadedPaths);
      throw err;
    }

    const status = failed.length === 0 ? "success" : "partial_success";

    return {
      package: pkg,
      uploaded,
      failed,
      status,
      summary: {
        total: documents.length,
        success: uploaded.length,
        failed: failed.length,
      },
    };
  }
}
