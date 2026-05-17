import CommonError from "../errors/CommonError.js";

/**
 * Service untuk fungsionalitas khusus Admin (Manajemen User, Statistik, Audit).
 */
export class AdminService {
  /**
   * @param {Object} adminRepository - Repository untuk data admin.
   * @param {Object} auditService - Service untuk pencatatan audit log.
   */
  constructor(adminRepository, auditService) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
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
   */
  async updateUser(userId, data) {
    return this.adminRepository.updateUserById(userId, data);
  }

  /**
   * Admin menghapus user secara permanen.
   */
  async deleteUser(targetUserId, adminId, req) {
    const result = await this.adminRepository.deleteUserById(targetUserId);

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

    const dummyTrends = {
      users: 12.5,
      documents: 5.4,
      groups: 2.0,
      verifications: 8.5,
    };

    return {
      counts: {
        users: realCounts.totalUsers,
        documents: realCounts.totalDocuments,
        groups: realCounts.totalGroups,
        verifications: realCounts.totalSignatures,
      },
      traffic: realTrafficData,
      trends: dummyTrends,
    };
  }

  /**
   * Mengambil semua dokumen di sistem.
   */
  async getAllDocuments() {
    return this.adminRepository.findAllDocuments();
  }

  /**
   * Mengambil audit log dengan dukungan pagination.
   */
  async getAllAuditLogs(page, limit) {
    return this.auditService.getAllLogs(page, limit);
  }

  /**
   * Admin menghapus dokumen secara paksa (moderasi).
   */
  async forceDeleteDocument(adminId, documentId, reason, req) {
    const result = await this.adminRepository.forceDeleteDocument(documentId);

    await this._logActivity(
      "FORCE_DELETE_DOCUMENT", 
      adminId, 
      documentId, 
      `Admin menghapus paksa dokumen. Alasan: ${reason || "_"}`, 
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
