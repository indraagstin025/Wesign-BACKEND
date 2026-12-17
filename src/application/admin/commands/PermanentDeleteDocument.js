import logger from "../../../utils/logger.js";
import { AUDIT_TARGET_TYPE } from "../../../config/constants.js";

export default class PermanentDeleteDocument {
  constructor(adminRepository, auditService, fileStorage = null) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
    this.fileStorage = fileStorage;
  }

  async execute(adminId, documentId, req) {
    const result = await this.adminRepository.hardDeleteDocument(documentId);

    const fileKeys = Array.isArray(result?.fileKeys) ? result.fileKeys : [];
    if (this.fileStorage && typeof this.fileStorage.deleteFile === "function") {
      for (const fileKey of fileKeys) {
        try {
          await this.fileStorage.deleteFile(fileKey);
        } catch (err) {
          logger.warn(`[Admin.permanentDelete] Gagal hapus file ${fileKey}: ${err.message}`);
        }
      }
    }

    if (this.auditService) {
      await this.auditService.log(
        "HARD_DELETE_DOCUMENT",
        adminId,
        documentId,
        `Admin menghapus dokumen secara permanen dari trash (${fileKeys.length} file dibersihkan).`,
        req,
        {
          targetType: AUDIT_TARGET_TYPE.DOCUMENT,
        },
      );
    }

    return result;
  }
}
