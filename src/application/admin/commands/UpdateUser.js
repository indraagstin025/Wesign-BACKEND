import { invalidateAuthUserCache } from "../../../middleware/authMiddleware.js";
import { invalidateUserCache } from "../../users/UserCacheHelper.js";
import { normalizeEmail } from "../../../utils/emailHelper.js";

export default class UpdateUser {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }

  async execute(userId, data) {
    const updatePayload = { ...data };
    if (Object.prototype.hasOwnProperty.call(updatePayload, "email") && updatePayload.email !== undefined) {
      updatePayload.email = normalizeEmail(updatePayload.email);
    }
    const updated = await this.adminRepository.updateUserById(userId, updatePayload);
    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidateUserCache(userId),
    ]);
    return updated;
  }
}
