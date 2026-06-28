export default class PermanentDeleteDocument {
  constructor(adminRepository, auditService) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
  }

  async execute(adminId, documentId, req) {
    const result = await this.adminRepository.hardDeleteDocument(documentId);

    if (this.auditService) {
      await this.auditService.log(
        "FORCE_DELETE_DOCUMENT",
        adminId,
        documentId,
        "Admin menghapus dokumen secara permanen dari trash.",
        req
      );
    }

    return result;
  }
}
