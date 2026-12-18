import CommonError from "../../errors/CommonError.js";
import { DOCUMENT_TYPES } from "../../config/constants.js";
import logger from "../../utils/logger.js";

/**
 * Trash-related use cases for packages.
 * Handles soft delete, get deleted packages, and restore.
 */
export class PackageTrashUseCases {
  /**
   * @param {object} deps
   * @param {object} deps.packageRepository
   * @param {object} deps.documentRepository
   * @param {object} deps.auditService
   * @param {function} deps.invalidatePkgsListCache
   * @param {function} deps.invalidateDocsListCacheForUser
   * @param {function} deps.getPackageDetails
   * @param {function} deps.cleanupUploadedPackageFiles
   */
  constructor({
    packageRepository,
    documentRepository,
    auditService,
    invalidatePkgsListCache,
    invalidateDocsListCacheForUser,
    getPackageDetails,
    cleanupUploadedPackageFiles,
  } = {}) {
    if (!packageRepository || !documentRepository) {
      throw CommonError.InternalServerError("PackageTrashUseCases: packageRepository dan documentRepository wajib diberikan.");
    }

    this.packageRepository = packageRepository;
    this.documentRepository = documentRepository;
    this.auditService = auditService;
    this._invalidatePkgsListCache = invalidatePkgsListCache;
    this._invalidateDocsListCacheForUser = invalidateDocsListCacheForUser;
    this._getPackageDetails = getPackageDetails;
    this._cleanupUploadedPackageFiles = cleanupUploadedPackageFiles;
  }

  /**
   * Audit-PackageDocument K-02: Pastikan dokumen turunan yang ikut dihapus
   * saat penghapusan paket benar-benar dimiliki oleh pemilik paket, bukan
   * dokumen grup, bukan dokumen personal mandiri (hanya `PackageItem`), dan
   * tidak sedang dalam proses finalisasi.
   */
  _canCascadeDeletePackageDocument(doc, userId) {
    if (!doc) return false;
    if (doc.userId !== undefined && String(doc.userId) !== String(userId)) return false;
    if (doc.groupId !== null && doc.groupId !== undefined) return false;
    if (doc.type !== undefined && doc.type !== DOCUMENT_TYPES.PACKAGE_ITEM) return false;
    if (doc.status === "finalizing") return false;
    return true;
  }

  _assertNoFinalizingDocument(pkg) {
    const hasFinalizing = (pkg?.documents || []).some(
      (packageDoc) => packageDoc?.docVersion?.document?.status === "finalizing"
    );
    if (hasFinalizing) {
      throw CommonError.Conflict(
        "Paket tidak dapat dihapus karena salah satu dokumen sedang diproses (finalizing)."
      );
    }
  }

  /**
   * Menghapus paket secara soft-delete.
   * Hanya pemilik yang boleh menghapus.
   */
  async deletePackage(packageId, userId) {
    const pkg = await this._getPackageDetails(packageId, userId);

    if (String(pkg.userId) !== String(userId)) {
      throw CommonError.Forbidden("Hanya pemilik paket yang dapat menghapus paket ini.");
    }

    this._assertNoFinalizingDocument(pkg);

    for (const packageDoc of (pkg.documents || [])) {
      const doc = packageDoc.docVersion?.document;
      const docId = doc?.id;
      if (!docId || !this._canCascadeDeletePackageDocument(doc, userId)) continue;
      try {
        await this.documentRepository.deleteById(docId);
      } catch (e) {
        logger.warn(`[PackageTrash] soft-delete dokumen ${docId} gagal: ${e.message}`);
      }
    }

    await this.packageRepository.deletePackage(packageId);

    if (this.auditService) {
      await this.auditService.log("DELETE_PACKAGE", userId, packageId, "Menghapus paket (soft delete).");
    }

    await Promise.all([
      this._invalidatePkgsListCache(userId),
      this._invalidateDocsListCacheForUser(userId),
    ]);

    return true;
  }

  /**
   * Mengambil paket milik user yang sudah di-soft-delete.
   */
  async getMyDeletedPackages(userId, { page = 1, limit = 10 } = {}) {
    return this.packageRepository.findDeletedPackages({ page, limit, userId });
  }

  /**
   * Restore paket milik user dari trash.
   * Hanya pemilik yang boleh restore.
   */
  async restoreMyPackage(packageId, userId) {
    const pkg = await this.packageRepository.findDeletedPackageById(packageId, userId);
    if (!pkg) throw CommonError.NotFound("Paket tidak ditemukan di trash.");

    const restored = await this.packageRepository.restorePackage(packageId);

    await Promise.all([
      this._invalidatePkgsListCache(userId),
      this._invalidateDocsListCacheForUser(userId),
    ]);

    return restored;
  }

  /**
   * Hard delete paket milik user dari trash.
   * Hanya pemilik yang boleh menghapus secara permanen.
   * Menghapus file fisik dari S3 (via cleanupUploadedPackageFiles) dan record dari DB.
   */
  async hardDeletePackage(packageId, userId) {
    const pkg = await this.packageRepository.findDeletedPackageById(packageId, userId);
    if (!pkg) {
      throw CommonError.NotFound("Paket tidak ditemukan di trash.");
    }

    this._assertNoFinalizingDocument(pkg);

    // Kumpulkan dokumen yang sah untuk ikut di-hard-delete (milik user & PackageItem)
    const deletableDocs = (pkg.documents || []).filter((pd) => {
      const doc = pd.docVersion?.document;
      if (!doc) return Boolean(pd.docVersion?.documentId);
      return this._canCascadeDeletePackageDocument(doc, userId);
    });

    const urlsToDelete = [];
    for (const pd of deletableDocs) {
      if (pd.docVersion) {
        if (pd.docVersion.url) urlsToDelete.push(pd.docVersion.url);
        if (pd.docVersion.auditTrailUrl) urlsToDelete.push(pd.docVersion.auditTrailUrl);
      }
    }

    // Await cleanup file fisik sebelum DB delete agar tidak ada orphaned files
    // jika proses crash setelah DB record terhapus tapi file belum selesai dihapus.
    if (urlsToDelete.length > 0 && this._cleanupUploadedPackageFiles) {
      try {
        await this._cleanupUploadedPackageFiles(urlsToDelete);
      } catch (err) {
        logger.error(`[PackageTrash] Gagal menghapus file fisik paket ${packageId}: ${err.message}`);
      }
    }

    // Hard delete dokumen yang bertipe PackageItem milik paket ini.
    for (const pd of deletableDocs) {
      const docId = pd.docVersion?.documentId || pd.docVersion?.document?.id;
      if (docId) {
        try {
          await this.documentRepository.hardDelete(docId);
        } catch (e) {
          logger.warn(`[PackageTrash] hard-delete dokumen ${docId} gagal: ${e.message}`);
        }
      }
    }

    // Terakhir, hard delete record paket dari DB
    await this.packageRepository.hardDeletePackage(packageId);

    if (this.auditService) {
      await this.auditService.log("HARD_DELETE_PACKAGE", userId, packageId, "Menghapus paket secara permanen.");
    }

    await Promise.all([
      this._invalidatePkgsListCache(userId),
      this._invalidateDocsListCacheForUser(userId),
    ]);

    return true;
  }
}
