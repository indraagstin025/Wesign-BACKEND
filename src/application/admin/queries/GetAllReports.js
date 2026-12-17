export default class GetAllReports {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }
  async execute(page = 1, limit = 10, status = null) {
    return this.adminRepository.findAllReports(page, limit, status);
  }
}
