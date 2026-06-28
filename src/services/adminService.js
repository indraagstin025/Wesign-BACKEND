import GetAllUsers from "../application/admin/queries/GetAllUsers.js";
import GetDashboardStats from "../application/admin/queries/GetDashboardStats.js";
import GetAllDocuments from "../application/admin/queries/GetAllDocuments.js";
import GetAllAuditLogs from "../application/admin/queries/GetAllAuditLogs.js";
import GetAllReports from "../application/admin/queries/GetAllReports.js";
import GetDeletedDocuments from "../application/admin/queries/GetDeletedDocuments.js";

import CreateNewUser from "../application/admin/commands/CreateNewUser.js";
import UpdateUser from "../application/admin/commands/UpdateUser.js";
import DeleteUser from "../application/admin/commands/DeleteUser.js";
import ForceDeleteDocument from "../application/admin/commands/ForceDeleteDocument.js";
import UpdateReportStatus from "../application/admin/commands/UpdateReportStatus.js";
import RestoreDocument from "../application/admin/commands/RestoreDocument.js";
import PermanentDeleteDocument from "../application/admin/commands/PermanentDeleteDocument.js";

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
    this.getAllUsersUseCase = new GetAllUsers(adminRepository);
    this.getDashboardStatsUseCase = new GetDashboardStats(adminRepository);
    this.getAllDocumentsUseCase = new GetAllDocuments(adminRepository);
    this.getAllAuditLogsUseCase = new GetAllAuditLogs(auditService);
    this.getAllReportsUseCase = new GetAllReports(adminRepository);
    this.getDeletedDocumentsUseCase = new GetDeletedDocuments(adminRepository);

    this.createNewUserUseCase = new CreateNewUser(adminRepository, auditService);
    this.updateUserUseCase = new UpdateUser(adminRepository);
    this.deleteUserUseCase = new DeleteUser(adminRepository, auditService);
    this.forceDeleteDocumentUseCase = new ForceDeleteDocument(adminRepository, auditService, fileStorage);
    this.updateReportStatusUseCase = new UpdateReportStatus(adminRepository, auditService);
    this.restoreDocumentUseCase = new RestoreDocument(adminRepository);
    this.permanentDeleteDocumentUseCase = new PermanentDeleteDocument(adminRepository, auditService);
  }

  async getAllUsers() {
    return this.getAllUsersUseCase.execute();
  }

  async createNewUser(userData, adminId, req) {
    return this.createNewUserUseCase.execute(userData, adminId, req);
  }

  async updateUser(userId, data) {
    return this.updateUserUseCase.execute(userId, data);
  }

  async deleteUser(targetUserId, adminId, req) {
    return this.deleteUserUseCase.execute(targetUserId, adminId, req);
  }

  async getDashboardStats() {
    return this.getDashboardStatsUseCase.execute();
  }

  async getAllDocuments(options = {}) {
    return this.getAllDocumentsUseCase.execute(options);
  }

  async getAllAuditLogs(page, limit) {
    return this.getAllAuditLogsUseCase.execute(page, limit);
  }

  async forceDeleteDocument(adminId, documentId, reason, req) {
    return this.forceDeleteDocumentUseCase.execute(adminId, documentId, reason, req);
  }

  async getAllReports() {
    return this.getAllReportsUseCase.execute();
  }

  async updateReportStatus(adminId, reportId, status, req) {
    return this.updateReportStatusUseCase.execute(adminId, reportId, status, req);
  }

  // ── Trash Management (Soft Delete) ──────────────────────────────────────

  async getDeletedDocuments({ page = 1, limit = 10 } = {}) {
    return this.getDeletedDocumentsUseCase.execute({ page, limit });
  }

  async restoreDocument(documentId) {
    return this.restoreDocumentUseCase.execute(documentId);
  }

  async permanentDeleteDocument(adminId, documentId, req) {
    return this.permanentDeleteDocumentUseCase.execute(adminId, documentId, req);
  }
}
