import CommonError from "../errors/CommonError.js";
import { cacheAside, invalidate } from "../lib/cache.js";

const DASHBOARD_LIMIT = 5;

/**
 * [BE-2] Dashboard summary cache.
 *
 * Endpoint dashboard adalah halaman landing yang sering diakses + dependency
 * 9 query DB (1 counts + 4 actions + 4 activities). Tanpa cache, user yang
 * pindah-pindah halaman = 9 query × N navigation per menit.
 *
 * Cache TTL pendek (60 detik) — trade-off: data dashboard bisa lag max 1 menit
 * dari mutation aktual. Acceptable karena dashboard bersifat informational,
 * bukan transactional.
 *
 * Untuk konsistensi yang lebih ketat, mutation yang mempengaruhi dashboard
 * data (create/sign document, accept/reject signature, dll) bisa langsung
 * panggil `invalidateDashboardCache(userId)`. Saat ini kita pakai TTL approach
 * dulu — bisa di-tighten kapan saja kalau lag 1 menit terasa terlalu besar.
 *
 * Key pattern: `dashboard:summary:{userId}`
 * TTL: 60 detik
 */
const DASHBOARD_CACHE_TTL_SECONDS = 60;
const dashboardCacheKey = (userId) => `dashboard:summary:${userId}`;

/**
 * Helper untuk invalidate cache dashboard user.
 * Panggil saat ada mutation yang ubah counts/actions/activities user.
 *
 * @param {string} userId
 */
export const invalidateDashboardCache = async (userId) => {
  if (!userId) return;
  await invalidate(dashboardCacheKey(userId));
};

/**
 * @class DashboardService
 * @description Service untuk menangani logika bisnis dashboard, termasuk ringkasan status, item tindakan, dan aktivitas terbaru.
 */
export class DashboardService {
  /**
   * @constructor
   * @param {import('../repositories/dashboardRepository.js').DashboardRepository} dashboardRepository - Repository utama dashboard.
   * @param {import('../repositories/groupDocumentSignerRepository.js').GroupDocumentSignerRepository} groupDocumentSignerRepository - Repository untuk tugas tanda tangan grup.
   * @throws {CommonError} Jika repository utama tidak disediakan.
   */
  constructor(dashboardRepository, groupDocumentSignerRepository) {
    if (!dashboardRepository) {
      throw CommonError.InternalServerError("DashboardRepository harus disediakan.");
    }

    this.dashboardRepository = dashboardRepository;
    this.groupDocumentSignerRepository = groupDocumentSignerRepository;
  }

  /**
   * @function getDashboardSummary
   * @description Mengambil ringkasan dashboard lengkap (Counts, Actions, Activities) untuk user tertentu.
   *
   * [BE-2] Cache 60 detik — endpoint dashboard sangat sering diakses dan punya
   *   9 query DB di belakangnya. Tanpa cache, navigation bolak-balik dashboard
   *   bisa hit DB ratusan kali per menit untuk data nyaris sama.
   *
   *   `cacheAside` graceful fallback: bila Redis tidak tersedia, langsung
   *   execute fn() seperti behavior lama (no-op cache).
   *
   * @param {string} userId - ID pengguna.
   * @returns {Promise<Object>} Objek berisi counts, actions, dan activities.
   */
  async getDashboardSummary(userId) {
    this._validateUserId(userId);

    return cacheAside(
      dashboardCacheKey(userId),
      () => this._buildDashboardSummary(userId),
      DASHBOARD_CACHE_TTL_SECONDS,
    );
  }

  /**
   * @private
   * @function _buildDashboardSummary
   * @description Build dashboard summary dari DB. Dipanggil oleh `getDashboardSummary`
   *   pada cache miss.
   */
  async _buildDashboardSummary(userId) {
    const results = await Promise.allSettled([this._getDocumentCounts(userId), this._getActionItems(userId), this._getRecentActivities(userId)]);

    const getValue = (result, defaultValue) => (result.status === "fulfilled" ? result.value : defaultValue);

    results.forEach((res, index) => {
      if (res.status === "rejected") {
        console.error(`[DashboardService] Query index ${index} failed:`, res.reason);
      }
    });

    return {
      counts: getValue(results[0], { waiting: 0, process: 0, completed: 0 }),
      actions: getValue(results[1], []),
      activities: getValue(results[2], []),
    };
  }

  /**
   * @private
   * @function _validateUserId
   * @description Memvalidasi keberadaan User ID.
   */
  _validateUserId(userId) {
    if (!userId) {
      throw CommonError.BadRequest("User ID tidak valid atau tidak ditemukan.");
    }
  }

  /**
   * @private
   * @function _getDocumentCounts
   * @description Menghitung jumlah dokumen berdasarkan status.
   */
  async _getDocumentCounts(userId) {
    const counts = await this.dashboardRepository.countAllStatuses(userId);
    // Memetakan hasil dinamis repository ke format yang diharapkan UI
    return {
      waiting: counts.draft || 0,
      process: (counts.pending || 0) + (counts.finalizing || 0),
      completed: counts.completed || 0,
    };
  }

  /**
   * @private
   * @function _getActionItems
   * @description Mengambil daftar tugas yang membutuhkan tindakan user (Personal, Group, Draft).
   */
  async _getActionItems(userId) {
    const [incomingRequests, myDrafts, groupPending, pendingPackages] = await Promise.all([
      this.dashboardRepository.findPendingSignatures(userId, DASHBOARD_LIMIT),
      this.dashboardRepository.findActionRequiredDocuments(userId, DASHBOARD_LIMIT),
      this.groupDocumentSignerRepository ? this.groupDocumentSignerRepository.findPendingByUser(userId) : Promise.resolve([]),
      this.dashboardRepository.findPendingPackageSignatures(userId, DASHBOARD_LIMIT),
    ]);

    const actionMap = new Map();

    // 1. Tanda Tangan Personal yang Menunggu
    incomingRequests.forEach((sig) => {
      const doc = sig.documentVersion.document;
      actionMap.set(doc.id, {
        id: doc.id,
        title: doc.title,
        ownerName: doc.owner.name,
        status: "NEED_SIGNATURE",
        type: "personal",
        updatedAt: doc.updatedAt,
      });
    });

    // 2. Tanda Tangan Grup yang Menunggu
    groupPending.forEach((task) => {
      if (!actionMap.has(task.document.id)) {
        actionMap.set(task.document.id, {
          id: task.document.id,
          title: task.document.title,
          ownerName: task.document.group?.name ? `Grup: ${task.document.group.name}` : "Group Request",
          status: "NEED_YOUR_SIGNATURE",
          type: "group",
          updatedAt: task.document.updatedAt,
          groupId: task.document.groupId,
        });
      }
    });

    // 3. Paket yang Perlu Ditandatangani (Bulk)
    pendingPackages.forEach((pkg) => {
        actionMap.set(`pkg_${pkg.id}`, {
            id: pkg.id,
            title: pkg.title || "Bulk Signing Package",
            ownerName: "Me (Bulk)",
            status: "DRAFT",
            type: "package",
            updatedAt: pkg.createdAt,
            count: pkg._count.documents
        });
    });

    // 4. Draft Milik Sendiri (Action Required)
    myDrafts.forEach((doc) => {
      if (!actionMap.has(doc.id)) {
        actionMap.set(doc.id, {
          id: doc.id,
          title: doc.title,
          ownerName: "Me",
          status: doc.status.toUpperCase(),
          type: "draft",
          updatedAt: doc.updatedAt,
        });
      }
    });

    return Array.from(actionMap.values())
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
      .slice(0, DASHBOARD_LIMIT);
  }

  /**
   * @private
   * @function _getRecentActivities
   * @description Mengambil histori aktivitas terbaru (Personal, Group, Package).
   */
  async _getRecentActivities(userId) {
    const [recentDocs, recentSignatures, recentGroupSignatures, recentPackageSignatures] = await Promise.all([
      this.dashboardRepository.findRecentUpdatedDocuments(userId, 5),
      this.dashboardRepository.findRecentSignatures(userId, 5),
      this.dashboardRepository.findRecentGroupSignatures(userId, 5),
      this.dashboardRepository.findRecentPackageSignatures(userId, 5),
    ]);

    // Gabungkan & Normalisasi semua aktivitas
    const allActivities = [
      ...recentDocs.map(doc => ({
        id: doc.id,
        title: doc.title,
        status: doc.status,
        updatedAt: doc.updatedAt,
        type: doc.groupId ? "group" : "personal",
        activityType: "edit",
        groupId: doc.groupId,
      })),
      ...this._normalizeSignatures(recentSignatures, "personal"),
      ...this._normalizeSignatures(recentGroupSignatures, "group"),
      ...this._normalizePackageSignatures(recentPackageSignatures)
    ];

    // Sortir sekali di akhir untuk mendapatkan 5 teratas yang benar-benar terbaru
    return allActivities
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
      .slice(0, 5);
  }

  /**
   * @private
   * @function _normalizeSignatures
   */
  _normalizeSignatures(signatures, forcedType = null) {
    return signatures.map((sig) => {
      const doc = sig.documentVersion.document;
      // Auto-detect type if not forced
      let type = forcedType || (doc.groupId ? "group" : "personal");

      return {
        id: doc.id,
        title: doc.title,
        status: "SIGNED",
        updatedAt: sig.signedAt,
        activityType: "signature",
        type: type,
        groupId: doc.groupId,
      };
    });
  }

  /**
   * @private
   * @function _normalizePackageSignatures
   */
  _normalizePackageSignatures(packageSignatures) {
    return packageSignatures.map((sig) => {
      const pkg = sig.packageDocument.package;
      const doc = sig.packageDocument.docVersion.document;
      return {
        id: doc.id,
        title: `${pkg.title || "Paket"} - ${doc.title}`,
        status: "SIGNED",
        updatedAt: sig.createdAt,
        activityType: "signature",
        type: "package",
      };
    });
  }
}
