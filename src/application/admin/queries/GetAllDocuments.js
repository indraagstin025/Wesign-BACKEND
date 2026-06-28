export default class GetAllDocuments {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }
  async execute(options = {}) {
    return this.adminRepository.findAllDocuments(options);
  }
}
