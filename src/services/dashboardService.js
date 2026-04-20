import CommonError from "../errors/CommonError.js";

const DASHBOARD_LIMIT = 5;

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
   * @param {string} userId - ID pengguna.
   * @returns {Promise<Object>} Objek berisi counts, actions, dan activities.
   */
  async getDashboardSummary(userId) {
    this._validateUserId(userId);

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
      process: counts.pending || 0,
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
