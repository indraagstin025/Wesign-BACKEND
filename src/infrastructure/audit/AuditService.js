import { getRealIpAddress } from "../../utils/requestHelper.js";

export default class AuditService {
  constructor(auditRepository) {
    this.auditRepository = auditRepository;
  }

  async log(action, actorId, targetId, description, req = null, options = {}) {
    const ipAddress = options.ipAddress || (req ? getRealIpAddress(req) : null);
    const userAgent = options.userAgent || (req ? req.headers?.["user-agent"] || null : null);

    return this.auditRepository.createLog({
      action,
      actorId,
      targetId: targetId ? String(targetId) : null,
      targetType: options.targetType || null,
      previousData: options.previousData !== undefined ? options.previousData : undefined,
      newData: options.newData !== undefined ? options.newData : undefined,
      description,
      ipAddress,
      userAgent,
    });
  }

  async getAllLogs(page, limit, filters = {}) {
    return this.auditRepository.findAllLogs(page, limit, filters);
  }
}
