import CommonError from "../../errors/CommonError.js";
import { cacheAside } from "../../lib/cache.js";
import { PKGS_LIST_CACHE_TTL_SECONDS, pkgsListCacheKey } from "./PackageCache.js";

/**
 * Query-related use cases for packages.
 * Handles getAllPackages (with cache) and getPackageDetails.
 */
export class PackageQueryUseCases {
  /**
   * @param {object} deps
   * @param {object} deps.packageRepository
   */
  constructor({ packageRepository } = {}) {
    if (!packageRepository) {
      throw CommonError.InternalServerError("PackageQueryUseCases: packageRepository wajib diberikan.");
    }
    this.packageRepository = packageRepository;
  }

  /**
   * Mengambil semua paket milik seorang user dengan server-side pagination.
   * @param {string} userId
   * @param {object} options - { page, limit, status, search }
   *
   * [Redis P2-2] Cache 60 detik. Invalidate di create/update/delete/sign/restore.
   */
  async getAllPackages(userId, { page = 1, limit = 5, status = null, search = null } = {}) {
    return cacheAside(
      pkgsListCacheKey(userId, page, limit, { status, search }),
      async () => {
        const result = await this.packageRepository.findAllPackages(userId, { page, limit, status, search });
        return {
          data: result.data.map(pkg => ({
            id: pkg.id,
            title: pkg.title,
            label: pkg.label,
            status: pkg.status,
            createdAt: pkg.createdAt,
            documentCount: pkg.documentCount,
            signedCount: pkg.signedCount,
            previewDoc: pkg.previewDoc,
          })),
          meta: result.meta,
        };
      },
      PKGS_LIST_CACHE_TTL_SECONDS,
    );
  }

  /**
   * Mengambil detail lengkap isi paket (Dokumen & Versi).
   */
  async getPackageDetails(packageId, userId) {
    const pkg = await this.packageRepository.findPackageById(packageId, userId);
    if (!pkg) throw CommonError.NotFound("Paket tidak ditemukan.");
    return pkg;
  }
}
