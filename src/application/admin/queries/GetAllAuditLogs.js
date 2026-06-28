export default class GetAllAuditLogs {
  constructor(auditService) {
    this.auditService = auditService;
  }
  async execute(page, limit) {
    return this.auditService.getAllLogs(page, limit);
  }
}
