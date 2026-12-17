export default class GetAllUsers {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }
  async execute(options = {}) {
    return this.adminRepository.findAllUsers(options);
  }
}
