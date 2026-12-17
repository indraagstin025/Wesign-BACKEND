import { normalizeEmail } from "../../../utils/emailHelper.js";
import { AUDIT_TARGET_TYPE } from "../../../config/constants.js";

export default class CreateNewUser {
  constructor(adminRepository, auditService) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
  }

  async execute(userData, adminId, req) {
    const normalizedUserData = {
      email: normalizeEmail(userData.email),
      password: userData.password,
      name: userData.name,
      isSuperAdmin: Boolean(userData.isSuperAdmin),
    };

    const newUser = await this.adminRepository.createUser(normalizedUserData);

    if (this.auditService) {
      await this.auditService.log(
        "CREATE_USER",
        adminId,
        newUser.id,
        `Admin membuat user baru: ${newUser.email}`,
        req,
        {
          targetType: AUDIT_TARGET_TYPE.USER,
          newData: {
            email: newUser.email,
            name: newUser.name,
            isSuperAdmin: newUser.isSuperAdmin,
          },
        },
      );
    }

    return newUser;
  }
}
