import CommonError from "../../../errors/CommonError.js";
import logger from "../../../utils/logger.js";

const DASHBOARD_LIMIT = 5;

/**
 * Use Case: GetDashboardSummary
 * Mengambil ringkasan dashboard lengkap (Counts, Actions, Activities) untuk user tertentu.
 */
export default class GetDashboardSummary {
  constructor(dashboardRepository, groupDocumentSignerRepository) {
    if (!dashboardRepository) {
      throw CommonError.InternalServerError("DashboardRepository harus disediakan.");
    }
    this.dashboardRepository = dashboardRepository;
    this.groupDocumentSignerRepository = groupDocumentSignerRepository;
  }

  async execute(userId) {
    if (!userId) {
      throw CommonError.BadRequest("User ID tidak valid atau tidak ditemukan.");
    }

    const results = await Promise.allSettled([
      this._getDocumentCounts(userId),
      this._getActionItems(userId),
      this._getRecentActivities(userId)
    ]);

    const getValue = (result, defaultValue) => (result.status === "fulfilled" ? result.value : defaultValue);

    let failedCount = 0;
    results.forEach((res, index) => {
      if (res.status === "rejected") {
        failedCount += 1;
        logger.error(`[GetDashboardSummary] Query index ${index} failed: ${res.reason?.message || res.reason}`);
      }
    });

    if (failedCount === results.length) {
      throw CommonError.DatabaseError("Gagal memuat data dashboard. Silakan coba beberapa saat lagi.");
    }

    return {
      counts: getValue(results[0], { waiting: 0, process: 0, completed: 0 }),
      actions: getValue(results[1], []),
      activities: getValue(results[2], []),
      ...(failedCount > 0 ? { partial: true } : {}),
    };
  }

  async _getDocumentCounts(userId) {
    const counts = await this.dashboardRepository.countAllStatuses(userId);
    return {
      waiting: counts.draft || 0,
      process: (counts.pending || 0) + (counts.finalizing || 0),
      completed: counts.completed || 0,
    };
  }

  async _getActionItems(userId) {
    const [incomingRequests, myDrafts, groupPending, pendingPackages] = await Promise.all([
      this.dashboardRepository.findPendingSignatures(userId, DASHBOARD_LIMIT),
      this.dashboardRepository.findActionRequiredDocuments(userId, DASHBOARD_LIMIT),
      this.groupDocumentSignerRepository ? this.groupDocumentSignerRepository.findPendingByUser(userId, DASHBOARD_LIMIT) : Promise.resolve([]),
      this.dashboardRepository.findPendingPackageSignatures(userId, DASHBOARD_LIMIT),
    ]);

    const actionMap = new Map();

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

  async _getRecentActivities(userId) {
    const [recentDocs, recentSignatures, recentGroupSignatures, recentPackageSignatures] = await Promise.all([
      this.dashboardRepository.findRecentUpdatedDocuments(userId, 5),
      this.dashboardRepository.findRecentSignatures(userId, 5),
      this.dashboardRepository.findRecentGroupSignatures(userId, 5),
      this.dashboardRepository.findRecentPackageSignatures(userId, 5),
    ]);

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

    return allActivities
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
      .slice(0, 5);
  }

  _normalizeSignatures(signatures, forcedType = null) {
    return signatures.map((sig) => {
      const doc = sig.documentVersion.document;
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
