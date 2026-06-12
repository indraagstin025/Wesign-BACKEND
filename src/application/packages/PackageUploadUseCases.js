import CommonError from "../../errors/CommonError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { DocumentAccessGuard } from "../../domain/DocumentAccessGuard.js";
import { FileUploadPipeline } from "../../infrastructure/upload/FileUploadPipeline.js";
import { StorageCleaner } from "../../infrastructure/storage/StorageCleaner.js";
import { Hasher } from "../../infrastructure/hashing/Hasher.js";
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
}
