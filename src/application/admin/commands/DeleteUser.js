import { invalidateAuthUserCache } from "../../../middleware/authMiddleware.js";
import { invalidateUserCache } from "../../../services/userService.js";
import AdminError from "../../../errors/AdminError.js";

export default class DeleteUser {
  constructor(adminRepository, auditService) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
  }

  async execute(targetUserId, adminId, req) {
    if (targetUserId === adminId) {
      throw AdminError.SelfActionNotAllowed("Tidak dapat menghapus akun Anda sendiri.");
    }
    const result = await this.adminRepository.deleteUserById(targetUserId);
    await Promise.all([
      invalidateAuthUserCache(targetUserId),
      invalidateUserCache(targetUserId),
    ]);

    if (this.auditService) {
      await this.auditService.log("DELETE_USER", adminId, targetUserId, "Admin menghapus user permanen.", req);
    }
    
    return result;
  }
}
