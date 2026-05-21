import CommonError from "../errors/CommonError.js";
import { invalidateAuthUserCache } from "../middleware/authMiddleware.js";
import { invalidateUserCache } from "./userService.js";

/**
 * Service untuk fungsionalitas khusus Admin (Manajemen User, Statistik, Audit).
 */
export class AdminService {
  /**
   * @param {Object} adminRepository - Repository untuk data admin.
   * @param {Object} auditService - Service untuk pencatatan audit log.
   * @param {Object} [fileStorage] - File storage untuk cleanup file fisik saat hard-delete.
   *   Optional — bila tidak diberikan, file fisik tidak dihapus (DB-only delete).
   */
  constructor(adminRepository, auditService, fileStorage = null) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
    this.fileStorage = fileStorage;
  }

  /**
   * Helper internal untuk mencatat aktivitas ke audit log.
   * @private
   */
  async _logActivity(action, adminId, targetId, details, req) {
    if (this.auditService) {
      await this.auditService.log(action, adminId, targetId, details, req);
    }
  }

  /**
   * Mengambil semua user yang terdaftar.
   */
  async getAllUsers() {
    return this.adminRepository.findAllUsers();
  }

  /**
   * Admin membuat user baru.
   */
  async createNewUser(userData, adminId, req) {
    const normalizedUserData = {
      ...userData,
      email: userData.email.toLowerCase(),
    };

    const newUser = await this.adminRepository.createUser(normalizedUserData);

    await this._logActivity("CREATE_USER", adminId, newUser.id, `Admin membuat user baru: ${newUser.email}`, req);
    
    return newUser;
  }

  /**
   * Memperbarui data user tertentu.
   *
   * [BE-15] Invalidate auth cache supaya perubahan `name`/`email`/`isSuperAdmin`/
   *   `userStatus` immediately effective di authMiddleware (tidak perlu nunggu TTL 5 menit).
   *   Penting untuk admin action — mis. suspend user harus segera berlaku.
   *
   * [Redis P1-4] Invalidate juga user profile + quota cache.
   */
  async updateUser(userId, data) {
    const updated = await this.adminRepository.updateUserById(userId, data);
    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidateUserCache(userId),
    ]);
    return updated;
  }

  /**
   * Admin menghapus user secara permanen.
   *
   * [BE-15] Invalidate auth cache untuk user yang dihapus — supaya request
   *   in-flight dengan token user tersebut langsung gagal di middleware.
   * [Redis P1-4] Invalidate profile + quota cache juga supaya tidak ada
   *   stale data tertinggal.
   */
  async deleteUser(targetUserId, adminId, req) {
    const result = await this.adminRepository.deleteUserById(targetUserId);
    await Promise.all([
      invalidateAuthUserCache(targetUserId),
      invalidateUserCache(targetUserId),
    ]);

    await this._logActivity("DELETE_USER", adminId, targetUserId, "Admin menghapus user permanen.", req);
    
    return result;
  }

  /**
   * Mengambil data statistik untuk dashboard admin.
   */
  async getDashboardStats() {
    const realCounts = await this.adminRepository.getSystemStats();
    const trafficLogs = await this.adminRepository.getTrafficStats();

    const trafficMap = {};
    for (let i = 0; i < 24; i++) {
      const hourLabel = `${i.toString().padStart(2, "0")}:00`;
      trafficMap[hourLabel] = 0;
    }

    trafficLogs.forEach((log) => {
      const date = new Date(log.createdAt);
      const hour = date.getHours();
      const label = `${hour.toString().padStart(2, "0")}:00`;

      if (trafficMap[label] !== undefined) {
        trafficMap[label]++;
      }
    });

    const realTrafficData = Object.keys(trafficMap).map((key) => ({
      name: key,
      requests: trafficMap[key],
    }));

    // [L-4] Trends real — hitung % growth 7 hari vs 7 hari sebelumnya.
    // Sebelumnya pakai hardcoded dummyTrends: { users: 12.5, documents: 5.4, ... }.
    const trends = await this.adminRepository.getTrendsStats();

    return {
      counts: {
        users: realCounts.totalUsers,
        documents: realCounts.totalDocuments,
        groups: realCounts.totalGroups,
        verifications: realCounts.totalSignatures,
      },
      traffic: realTrafficData,
      trends,
    };
  }

  /**
   * Mengambil semua dokumen di sistem (paginated).
   * @param {{page?:number, limit?:number, search?:string, status?:string}} [options]
   */
  async getAllDocuments(options = {}) {
    return this.adminRepository.findAllDocuments(options);
  }

  /**
   * Mengambil audit log dengan dukungan pagination.
   */
  async getAllAuditLogs(page, limit) {
    return this.auditService.getAllLogs(page, limit);
  }

  /**
   * Admin menghapus dokumen secara paksa (moderasi).
   *
   * [CR-2] Sebelumnya hanya soft-delete (extension intercept). Sekarang
   * benar-benar hard-delete dari DB + cleanup file fisik di Backblaze
   * (best-effort, tidak rollback bila storage gagal).
   */
  async forceDeleteDocument(adminId, documentId, reason, req) {
    const result = await this.adminRepository.forceDeleteDocument(documentId);

    // Best-effort cleanup file fisik di storage. Bila gagal, log saja —
    // jangan rollback DB delete yang sudah sukses.
    if (this.fileStorage && Array.isArray(result.fileUrls)) {
      for (const url of result.fileUrls) {
        try {
          await this.fileStorage.deleteFile(url);
        } catch (err) {
          console.warn(`[AdminService.forceDelete] Gagal hapus file ${url}: ${err.message}`);
        }
      }
    }

    await this._logActivity(
      "FORCE_DELETE_DOCUMENT",
      adminId,
      documentId,
      `Admin menghapus paksa dokumen. Alasan: ${reason || "_"}. ${result.fileUrls?.length || 0} file dihapus.`,
      req
    );

    return result;
  }

  /**
   * Mengambil semua laporan dari user.
   */
  async getAllReports() {
    return this.adminRepository.findAllReports();
  }

  /**
   * Update status laporan user (Moderasi Laporan).
   */
  async updateReportStatus(adminId, reportId, status, req) {
    const validStatuses = ["PENDING", "IN_PROGRESS", "RESOLVED", "REJECTED"];
    if (!validStatuses.includes(status)) {
      throw CommonError.BadRequest("Status laporan tidak valid.");
    }

    const updatedReport = await this.adminRepository.updateReportStatus(reportId, status);

    await this._logActivity(
      "RESOLVE_USER_REPORT",
      adminId,
      reportId,
      `Admin mengubah status laporan menjadi ${status}`,
      req
    );

    return updatedReport;
  }

  // ── Trash Management (Soft Delete) ──────────────────────────────────────

  /**
   * Mengambil dokumen yang sudah di-soft-delete.
   */
  async getDeletedDocuments({ page = 1, limit = 10 } = {}) {
    return this.adminRepository.findDeletedDocuments({ page, limit });
  }

  /**
   * Restore dokumen dari trash.
   */
  async restoreDocument(documentId) {
    return this.adminRepository.restoreDocument(documentId);
  }

  /**
   * Hard delete dokumen secara permanen.
   */
  async permanentDeleteDocument(adminId, documentId, req) {
    const result = await this.adminRepository.hardDeleteDocument(documentId);

    await this._logActivity(
      "FORCE_DELETE_DOCUMENT",
      adminId,
      documentId,
      "Admin menghapus dokumen secara permanen dari trash.",
      req
    );

    return result;
  }
}
