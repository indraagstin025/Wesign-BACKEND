import { getRealIpAddress } from "../../utils/requestHelper.js";

export default class AuditService {
  constructor(auditRepository) {
    this.auditRepository = auditRepository;
  }

  async log(action, actorId, targetId, description, req = null) {
    const ipAddress = req ? getRealIpAddress(req) : null;
    const userAgent = req ? req.headers?.["user-agent"] || null : null;

    return this.auditRepository.createLog({
      action,
      actorId,
      targetId: targetId ? String(targetId) : null,
      description,
      ipAddress,
      userAgent,
    });
  }

  async getAllLogs(page, limit) {
    return this.auditRepository.findAllLogs(page, limit);
  }
}
