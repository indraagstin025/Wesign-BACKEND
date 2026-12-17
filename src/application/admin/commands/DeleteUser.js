import { invalidateAuthUserCache } from "../../../middleware/authMiddleware.js";
import { invalidateUserCache } from "../../users/UserCacheHelper.js";
import AdminError from "../../../errors/AdminError.js";
import CommonError from "../../../errors/CommonError.js";
import { disconnectUserSockets } from "../../../socket/socketRegistry.js";
import { AUDIT_TARGET_TYPE } from "../../../config/constants.js";
import logger from "../../../utils/logger.js";

export default class DeleteUser {
  constructor(adminRepository, auditService, avatarStorage = null) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
    this.avatarStorage = avatarStorage;
  }

  async execute(targetUserId, adminId, req) {
    if (targetUserId === adminId) {
      throw AdminError.SelfActionNotAllowed("Tidak dapat menghapus akun Anda sendiri.");
    }

    if (
      typeof this.adminRepository.findUserById === "function" &&
      typeof this.adminRepository.countActiveSuperAdmins === "function"
    ) {
      const targetUser = await this.adminRepository.findUserById(targetUserId);
      if (targetUser?.isSuperAdmin) {
        const remainingSuperAdmins = await this.adminRepository.countActiveSuperAdmins(targetUserId);
        if (remainingSuperAdmins === 0) {
          throw CommonError.Conflict("Tidak dapat menghapus super admin aktif terakhir.");
        }
      }
    }

    let avatarPaths = [];
    if (typeof this.adminRepository.findUserAvatarPaths === "function") {
      avatarPaths = await this.adminRepository.findUserAvatarPaths(targetUserId).catch((err) => {
        logger.warn(`[DeleteUser] Gagal membaca avatar user ${targetUserId}: ${err.message}`);
        return [];
      });
    }

    const result = await this.adminRepository.deleteUserById(targetUserId);

    let purgedRows = 0;
    let avatarCleanupFailed = false;

    if (typeof this.adminRepository.purgeUserProfilePictures === "function") {
      try {
        purgedRows = await this.adminRepository.purgeUserProfilePictures(targetUserId);
      } catch (err) {
        avatarCleanupFailed = true;
        console.warn(`[DeleteUser] Gagal menghapus baris foto user ${targetUserId}: ${err.message}`);
      }
    }

    let deletedObjects = 0;
    if (this.avatarStorage && typeof this.avatarStorage.deleteFile === "function") {
      for (const filePath of avatarPaths) {
        try {
          await this.avatarStorage.deleteFile(filePath);
          deletedObjects += 1;
        } catch (err) {
          avatarCleanupFailed = true;
          console.warn(`[DeleteUser] Gagal menghapus objek avatar ${filePath}: ${err.message}`);
        }
      }
    }

    await Promise.all([
      invalidateAuthUserCache(targetUserId),
      invalidateUserCache(targetUserId),
    ]);

    await disconnectUserSockets(targetUserId, {
      reason: "account-deleted",
      message: "Akun ini telah dihapus. Sesi Anda berakhir.",
    });

    if (this.auditService) {
      await this.auditService.log(
        "DELETE_USER",
        adminId,
        targetUserId,
        "Admin melakukan soft delete user.",
        req,
        {
          targetType: AUDIT_TARGET_TYPE.USER,
          newData: {
            deletionType: "SOFT_DELETE",
            avatarRowsPurged: purgedRows,
            avatarObjectsDeleted: deletedObjects,
            avatarCleanupFailed,
          },
        },
      );
    }

    return result;
  }
}
