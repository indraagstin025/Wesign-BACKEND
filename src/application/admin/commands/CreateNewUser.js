export default class CreateNewUser {
  constructor(adminRepository, auditService) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
  }
  
  async execute(userData, adminId, req) {
    const normalizedUserData = {
      ...userData,
      email: userData.email.toLowerCase(),
    };

    const newUser = await this.adminRepository.createUser(normalizedUserData);

    if (this.auditService) {
      await this.auditService.log("CREATE_USER", adminId, newUser.id, `Admin membuat user baru: ${newUser.email}`, req);
    }
    
    return newUser;
  }
}
