import logger from "../../../utils/logger.js";
import { invalidatePattern } from "../../../lib/cache.js";

export default class RestoreDocument {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }

  async execute(documentId, adminId = null, _req = null) {
    const restored = await this.adminRepository.restoreDocument(documentId);
    if (restored?.userId) {
      await invalidatePattern(`docs:list:${restored.userId}:*`).catch(() => {});
    }
    logger.info(`[Admin] Restore document documentId=${documentId} by adminId=${adminId || "unknown"}`);
    return restored;
  }
}
