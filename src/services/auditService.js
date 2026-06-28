import InfraAuditService from "../infrastructure/audit/AuditService.js";

export class AuditService {
  constructor(auditRepository) {
    this.infraAuditService = new InfraAuditService(auditRepository);
  }

  async log(action, actorId, targetId, description, req = null) {
    return this.infraAuditService.log(action, actorId, targetId, description, req);
  }

  async getAllLogs(page, limit) {
    return this.infraAuditService.getAllLogs(page, limit);
  }
}

