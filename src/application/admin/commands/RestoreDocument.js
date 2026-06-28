export default class RestoreDocument {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }

  async execute(documentId) {
    return this.adminRepository.restoreDocument(documentId);
  }
}
