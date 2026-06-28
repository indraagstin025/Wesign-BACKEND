export default class GetAllUsers {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }
  async execute() {
    return this.adminRepository.findAllUsers();
  }
}
