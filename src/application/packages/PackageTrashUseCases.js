import CommonError from "../../errors/CommonError.js";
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
   * Menghapus paket secara soft-delete.
   * Hanya pemilik yang boleh menghapus.
   */
  async deletePackage(packageId, userId) {
    const pkg = await this._getPackageDetails(packageId, userId);

    if (String(pkg.userId) !== String(userId)) {
      throw CommonError.Forbidden("Hanya pemilik paket yang dapat menghapus paket ini.");
    }

    for (const packageDoc of pkg.documents) {
      const docId = packageDoc.docVersion?.document?.id;
      if (!docId) continue;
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
    const pkg = await this.packageRepository.findDeletedPackageById(packageId);
    if (!pkg) throw CommonError.NotFound("Paket tidak ditemukan di trash.");

    if (String(pkg.userId) !== String(userId)) {
      throw CommonError.Forbidden("Anda hanya bisa me-restore paket milik sendiri.");
    }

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
    const pkg = await this.packageRepository.findDeletedPackageById(packageId);
    if (!pkg) {
      throw CommonError.NotFound("Paket tidak ditemukan di trash.");
    }

    if (String(pkg.userId) !== String(userId)) {
      throw CommonError.Forbidden("Anda hanya bisa menghapus permanen paket milik sendiri.");
    }

    // Kumpulkan URL file dari semua dokumen di dalam paket untuk dihapus secara fisik
    const urlsToDelete = [];
    if (pkg.documents) {
      for (const pd of pkg.documents) {
        if (pd.docVersion) {
          if (pd.docVersion.url) urlsToDelete.push(pd.docVersion.url);
          if (pd.docVersion.auditTrailUrl) urlsToDelete.push(pd.docVersion.auditTrailUrl);
        }
      }
    }

    // Hapus file fisik di background
    if (urlsToDelete.length > 0 && this._cleanupUploadedPackageFiles) {
      this._cleanupUploadedPackageFiles(urlsToDelete).catch((err) => {
        logger.error(`[PackageTrash] Gagal menghapus file fisik paket ${packageId}: ${err.message}`);
      });
    }

    // Hard delete dokumen yang bertipe package_item milik paket ini.
    // Relasi cascade DB biasanya menghapus baris tabel signing_packages dan child-nya, 
    // tapi tabel documents (package_item) tidak selalu ter-cascade dari signing_packages.
    // Oleh karena itu, kita hard delete documents secara eksplisit.
    if (pkg.documents) {
      for (const pd of pkg.documents) {
        if (pd.docVersion && pd.docVersion.documentId) {
          try {
            await this.documentRepository.hardDelete(pd.docVersion.documentId);
          } catch (e) {
            logger.warn(`[PackageTrash] hard-delete dokumen ${pd.docVersion.documentId} gagal: ${e.message}`);
          }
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
