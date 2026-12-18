import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";

import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { Hasher } from "../../infrastructure/hashing/Hasher.js";
import {
  invalidatePkgsListCache,
  invalidateDocsListCacheForUser,
} from "./PackageCache.js";
import { PackageQueryUseCases } from "./PackageQueryUseCases.js";
import { PackageUploadUseCases } from "./PackageUploadUseCases.js";
import { PackageSigningJobUseCases } from "./PackageSigningJobUseCases.js";
import { PackageSigningUseCases } from "./PackageSigningUseCases.js";
import { PackageTrashUseCases } from "./PackageTrashUseCases.js";
import { PackageArchiveUseCases } from "./PackageArchiveUseCases.js";

/**
 * @file packageService.js
 * @description Service untuk manajemen paket dokumen (Bulk Signing).
 * Menggunakan komponen upload, cleanup, akses, dan hashing lewat composition.
 */
export class PackageUseCases {
  /**
   * @param {Object} packageRepository
   * @param {Object} documentRepository
   * @param {Object} versionRepository
   * @param {Object} pdfService
   * @param {Object} auditService
   * @param {Object} userService
   * @param {Object} fileStorage
   */
  constructor({
    packageRepository,
    documentRepository,
    versionRepository,
    pdfService,
    auditService,
    userService,
    fileStorage,
    uploadPipeline = null,
    storageCleaner = null,
    accessGuard = null,
    hasher = null,
    uploadConcurrency = null,
    signingJobService = null,
  } = {}) {
    if (!packageRepository || !documentRepository || !versionRepository || !pdfService || !auditService) {
      throw CommonError.InternalServerError("PackageService: Semua Repository dan Service pendukung wajib diberikan.");
    }

    this.packageRepository = packageRepository;
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.pdfService = pdfService;
    this.auditService = auditService;
    this.userService = userService;
    this.fileStorage = fileStorage;
    this.hasher = hasher || new Hasher();
    this.signingJobService = signingJobService;

    this._query = new PackageQueryUseCases({ packageRepository });
    this._upload = new PackageUploadUseCases({
      documentRepository,
      packageRepository,
      fileStorage,
      uploadPipeline,
      storageCleaner,
      accessGuard,
      hasher: this.hasher,
      uploadConcurrency,
    });
    this._signingJob = new PackageSigningJobUseCases({
      packageRepository,
      versionRepository,
      signingJobService,
    });
    this._signing = new PackageSigningUseCases({
      packageRepository,
      versionRepository,
      pdfService,
      auditService,
      userService,
      fileStorage,
      hasher: this.hasher,
      signingJobUseCases: this._signingJob,
      invalidatePkgsListCache: this._invalidatePkgsListCache.bind(this),
      invalidateDocsListCacheForUser: this._invalidateDocsListCacheForUser.bind(this),
      getPackageDetails: this.getPackageDetails.bind(this),
    });
    this._archive = fileStorage
      ? new PackageArchiveUseCases({
          fileStorage,
          getPackageDetails: this.getPackageDetails.bind(this),
        })
      : null;
    this._trash = new PackageTrashUseCases({
      packageRepository,
      documentRepository,
      auditService,
      invalidatePkgsListCache: this._invalidatePkgsListCache.bind(this),
      invalidateDocsListCacheForUser: this._invalidateDocsListCacheForUser.bind(this),
      getPackageDetails: this.getPackageDetails.bind(this),
      cleanupUploadedPackageFiles: this._cleanupUploadedPackageFiles.bind(this),
    });
  }

  async _processDocumentUpload(userId, file) {
    return this._upload._processDocumentUpload(userId, file);
  }

  async _safeDeleteUploadedFile(filePath) {
    return this._upload._safeDeleteUploadedFile(filePath);
  }

  _validatePackageUploadFiles(files) {
    return this._upload._validatePackageUploadFiles(files);
  }

  async _cleanupUploadedPackageFiles(uploadedPaths) {
    return this._upload._cleanupUploadedPackageFiles(uploadedPaths);
  }

  async _cleanupPackageUploadDocuments(uploaded) {
    return this._upload._cleanupPackageUploadDocuments(uploaded);
  }

  async _verifyAccess(document, userId, errorMessage) {
    return this._upload.verifyAccess(document, userId, errorMessage);
  }

  async _createPackageSignaturesOrThrow(signaturesToCreate, contextLabel) {
    return this._signingJob.createPackageSignaturesOrThrow(signaturesToCreate, contextLabel);
  }

  /**
   * Membuat paket dari dokumen-dokumen yang sudah ada di sistem.
   */
  async createPackage(userId, title, documentIds, label = "General") {
    if (!Array.isArray(documentIds) || documentIds.length === 0) {
      throw CommonError.BadRequest("Daftar dokumen tidak boleh kosong.");
    }

    const limit = DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS;

    if (documentIds.length > limit) {
      throw CommonError.BadRequest(`Maksimal ${limit} dokumen per paket.`);
    }

    const uniqueDocumentIds = [...new Set(documentIds.filter(Boolean))];
    if (uniqueDocumentIds.length !== documentIds.length) {
      throw CommonError.BadRequest("Daftar dokumen paket mengandung ID duplikat atau tidak valid.");
    }

    const docVersionIds = [];
    const docs = await Promise.all(
      uniqueDocumentIds.map((docId) => this.documentRepository.findById(docId, userId))
    );

    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      if (!doc || doc.deletedAt) {
        throw DocumentError.NotFound(`Dokumen dengan ID '${uniqueDocumentIds[i]}' tidak ditemukan.`);
      }
      // Audit-PackageDocument K-01: Wajib pemilik dokumen personal (bukan sekadar akses baca/signer/dokumen grup)
      if (doc.userId !== undefined && String(doc.userId) !== String(userId)) {
        throw DocumentError.Forbidden(
          `Hanya pemilik dokumen yang dapat memasukkan '${doc.title}' ke dalam paket.`
        );
      }
      if (doc.groupId !== null && doc.groupId !== undefined) {
        throw CommonError.BadRequest(
          `Dokumen grup '${doc.title}' tidak dapat dimasukkan ke dalam paket personal.`
        );
      }
      await this._verifyAccess(doc, userId, `Anda tidak memiliki izin atas dokumen '${doc.title}'.`);
      if (!doc.currentVersionId) throw DocumentError.InvalidVersion("Dokumen tidak memiliki versi aktif.", doc.id);
      if (doc.status === "completed") throw CommonError.BadRequest(`Dokumen '${doc.title}' sudah selesai.`);
      docVersionIds.push(doc.currentVersionId);
    }

    if (docVersionIds.length === 0) throw CommonError.BadRequest("Daftar dokumen tidak boleh kosong.");

    const pkg = await this.packageRepository.createPackageWithDocuments(
      userId,
      title || "Paket Baru",
      label || "General",
      docVersionIds
    );

    await this._invalidatePkgsListCache(userId);

    return pkg;
  }

  /**
   * Membuat paket sekaligus mengunggah file-file baru secara bulk.
   */
  async createPackageMultiUpload(userId, title, label, files) {
    const result = await this._upload.createPackageMultiUpload(userId, title, label, files);
    await this._invalidatePkgsListCache(userId);
    return result;
  }

  /**
   * Generate batch presigned URLs untuk direct upload dokumen paket.
   */
  async getBatchPresignedUrls(userId, files) {
    return this._upload.getBatchPresignedUrls(userId, files);
  }

  /**
   * Konfirmasi direct upload dokumen paket.
   */
  async confirmPackageDirectUpload(userId, { title, label, documents }) {
    const result = await this._upload.confirmPackageDirectUpload(userId, { title, label, documents });
    await this._invalidatePkgsListCache(userId);
    return result;
  }

  async getAllPackages(userId, { page = 1, limit = 5, status = null, search = null } = {}) {
    return this._query.getAllPackages(userId, { page, limit, status, search });
  }

  async _invalidatePkgsListCache(userId) {
    return invalidatePkgsListCache(userId);
  }

  async _invalidateDocsListCacheForUser(userId) {
    return invalidateDocsListCacheForUser(userId);
  }

  async getPackageDetails(packageId, userId) {
    return this._query.getPackageDetails(packageId, userId);
  }

  /**
   * Menandatangani seluruh dokumen dalam sebuah paket (Bulk Signing).
   */
  async signPackage(packageId, userId, signaturesPayload, userIpAddress, req = null, auditTrailMode = "embedded", extras = {}) {
    return this._signing.signPackage(packageId, userId, signaturesPayload, userIpAddress, req, auditTrailMode, extras);
  }

  /**
   * Menyiapkan daftar file ZIP paket (validasi owner + status completed).
   */
  async prepareArchive(packageId, userId) {
    if (!this._archive) throw CommonError.InternalServerError("fileStorage belum dikonfigurasi.");
    return this._archive.prepareArchive(packageId, userId);
  }

  async streamArchive(entries, output) {
    return this._archive.streamArchive(entries, output);
  }

  /**
   * Mengubah judul atau label paket.
   */
  async updatePackage(packageId, userId, data) {
    await this.getPackageDetails(packageId, userId);
    const updated = await this.packageRepository.updatePackage(packageId, data);
    await this._invalidatePkgsListCache(userId);
    return updated;
  }

  /**
   * Menghapus paket secara soft-delete.
   */
  async deletePackage(packageId, userId) {
    return this._trash.deletePackage(packageId, userId);
  }

  // ── Trash (Soft Delete) — User Self-Service ─────────────────────────────

  async getMyDeletedPackages(userId, { page = 1, limit = 5 } = {}) {
    return this._trash.getMyDeletedPackages(userId, { page, limit });
  }

  async restoreMyPackage(packageId, userId) {
    return this._trash.restoreMyPackage(packageId, userId);
  }

  async hardDeletePackage(packageId, userId) {
    return this._trash.hardDeletePackage(packageId, userId);
  }
}
