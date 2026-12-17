import GetAllUsers from "./queries/GetAllUsers.js";
import GetDashboardStats from "./queries/GetDashboardStats.js";
import GetAllDocuments from "./queries/GetAllDocuments.js";
import GetAllAuditLogs from "./queries/GetAllAuditLogs.js";
import GetAllReports from "./queries/GetAllReports.js";
import GetDeletedDocuments from "./queries/GetDeletedDocuments.js";

import CreateNewUser from "./commands/CreateNewUser.js";
import UpdateUser from "./commands/UpdateUser.js";
import DeleteUser from "./commands/DeleteUser.js";
import ForceDeleteDocument from "./commands/ForceDeleteDocument.js";
import UpdateReportStatus from "./commands/UpdateReportStatus.js";
import RestoreDocument from "./commands/RestoreDocument.js";
import PermanentDeleteDocument from "./commands/PermanentDeleteDocument.js";

/**
 * UseCases untuk fungsionalitas Admin (Manajemen User, Dokumen, Statistik, Audit).
 */
export class AdminUseCases {
  constructor(adminRepository, auditService, fileStorage = null, avatarStorage = null) {
    this.getAllUsersUseCase = new GetAllUsers(adminRepository);
    this.getDashboardStatsUseCase = new GetDashboardStats(adminRepository);
    this.getAllDocumentsUseCase = new GetAllDocuments(adminRepository);
    this.getAllAuditLogsUseCase = new GetAllAuditLogs(auditService);
    this.getAllReportsUseCase = new GetAllReports(adminRepository);
    this.getDeletedDocumentsUseCase = new GetDeletedDocuments(adminRepository);

    this.createNewUserUseCase = new CreateNewUser(adminRepository, auditService);
    this.updateUserUseCase = new UpdateUser(adminRepository, auditService);
    this.deleteUserUseCase = new DeleteUser(adminRepository, auditService, avatarStorage);
    this.forceDeleteDocumentUseCase = new ForceDeleteDocument(adminRepository, auditService, fileStorage);
    this.updateReportStatusUseCase = new UpdateReportStatus(adminRepository, auditService);
    this.restoreDocumentUseCase = new RestoreDocument(adminRepository);
    this.permanentDeleteDocumentUseCase = new PermanentDeleteDocument(adminRepository, auditService, fileStorage);
  }

  async getAllUsers(options = {}) {
    return this.getAllUsersUseCase.execute(options);
  }

  async createNewUser(userData, adminId, req) {
    return this.createNewUserUseCase.execute(userData, adminId, req);
  }

  async updateUser(userId, updateData, adminId = null, req = null) {
    return this.updateUserUseCase.execute(userId, updateData, adminId, req);
  }

  async deleteUser(userId, adminId, req) {
    return this.deleteUserUseCase.execute(userId, adminId, req);
  }

  async forceDeleteDocument(adminId, documentId, reason, req) {
    return this.forceDeleteDocumentUseCase.execute(adminId, documentId, reason, req);
  }

  async restoreDocument(documentId, adminId = null, req = null) {
    return this.restoreDocumentUseCase.execute(documentId, adminId, req);
  }

  async permanentDeleteDocument(adminId, documentId, req) {
    return this.permanentDeleteDocumentUseCase.execute(adminId, documentId, req);
  }

  async getDeletedDocuments(page, limit) {
    return this.getDeletedDocumentsUseCase.execute(page, limit);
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

  async getAllReports(page = 1, limit = 10, status = null) {
    return this.getAllReportsUseCase.execute(page, limit, status);
  }

  async updateReportStatus(adminId, reportId, status, req) {
    return this.updateReportStatusUseCase.execute(adminId, reportId, status, req);
  }
}

export default AdminUseCases;
