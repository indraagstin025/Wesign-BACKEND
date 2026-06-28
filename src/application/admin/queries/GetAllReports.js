export default class GetAllReports {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }
  async execute() {
    return this.adminRepository.findAllReports();
  }
}
