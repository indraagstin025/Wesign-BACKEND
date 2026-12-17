import logger from "../../../utils/logger.js";

export default class ForceDeleteDocument {
  constructor(adminRepository, auditService, fileStorage) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
    this.fileStorage = fileStorage;
  }

  async execute(adminId, documentId, reason, req) {
    const result = await this.adminRepository.forceDeleteDocument(documentId);

    if (this.fileStorage && Array.isArray(result.fileUrls)) {
      for (const url of result.fileUrls) {
        try {
          await this.fileStorage.deleteFile(url);
        } catch (err) {
          logger.warn(`[AdminService.forceDelete] Gagal hapus file ${url}: ${err.message}`);
        }
      }
    }

    if (this.auditService) {
      await this.auditService.log(
        "FORCE_DELETE_DOCUMENT",
        adminId,
        documentId,
        `Admin menghapus paksa dokumen. Alasan: ${reason || "_"}. ${result.fileUrls?.length || 0} file dihapus.`,
        req
      );
    }

    return result;
  }
}
