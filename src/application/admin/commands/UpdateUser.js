import { invalidateAuthUserCache } from "../../../middleware/authMiddleware.js";
import { invalidateUserCache } from "../../../services/userService.js";

export default class UpdateUser {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }

  async execute(userId, data) {
    const updated = await this.adminRepository.updateUserById(userId, data);
    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidateUserCache(userId),
    ]);
    return updated;
  }
}
