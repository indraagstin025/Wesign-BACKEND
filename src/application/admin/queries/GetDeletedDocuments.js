export default class GetDeletedDocuments {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }
  async execute({ page = 1, limit = 10 } = {}) {
    return this.adminRepository.findDeletedDocuments({ page, limit });
  }
}
