import { invalidateAuthUserCache } from "../../../middleware/authMiddleware.js";
import { invalidateUserCache } from "../../users/UserCacheHelper.js";
import { normalizeEmail } from "../../../utils/emailHelper.js";
import { disconnectUserSockets } from "../../../socket/socketRegistry.js";
import { AUDIT_TARGET_TYPE } from "../../../config/constants.js";
import CommonError from "../../../errors/CommonError.js";

const INACTIVE_STATUSES = new Set(["SUSPENDED", "INACTIVE", "DISABLED", "BANNED"]);

const AUDIT_FIELDS = Object.freeze([
  "email",
  "name",
  "phoneNumber",
  "title",
  "company",
  "address",
  "isSuperAdmin",
  "userStatus",
  "isVerified",
  "googleId",
  "authProvider",
  "deletedAt",
]);

export default class UpdateUser {
  constructor(adminRepository, auditService = null) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
  }

  async execute(userId, data, adminId = null, req = null) {
    const updatePayload = { ...data };

    // Password kosong berarti "tidak diubah". Tanpa ini, Prisma akan
    // menulis string kosong ke kolom password dan user tidak bisa login.
    if (
      Object.prototype.hasOwnProperty.call(updatePayload, "password") &&
      !updatePayload.password
    ) {
      delete updatePayload.password;
    }

    if (Object.prototype.hasOwnProperty.call(updatePayload, "email") && updatePayload.email !== undefined) {
      updatePayload.email = normalizeEmail(updatePayload.email);
    }

    const previousUser = typeof this.adminRepository.findUserById === "function"
      ? await this.adminRepository.findUserById(userId)
      : null;

    // Proteksi super admin aktif terakhir: jangan izinkan demosi/nonaktifkan
    // jika tidak ada super admin aktif tersisa di sistem.
    const willDemoteOrDisableSuperAdmin =
      previousUser?.isSuperAdmin &&
      (updatePayload.isSuperAdmin === false ||
        (typeof updatePayload.userStatus === "string" && updatePayload.userStatus !== "ACTIVE"));
    if (
      willDemoteOrDisableSuperAdmin &&
      typeof this.adminRepository.countActiveSuperAdmins === "function"
    ) {
      const remainingSuperAdmins = await this.adminRepository.countActiveSuperAdmins(userId);
      if (remainingSuperAdmins === 0) {
        throw CommonError.Conflict(
          "Tidak dapat mencabut hak atau menonaktifkan super admin aktif terakhir."
        );
      }
    }

    const updated = await this.adminRepository.updateUserById(userId, updatePayload);

    const shouldRevokeSessions =
      Boolean(updatePayload.password) ||
      (typeof updatePayload.userStatus === "string" &&
        INACTIVE_STATUSES.has(updatePayload.userStatus));

    if (shouldRevokeSessions && typeof this.adminRepository.revokeAllUserSessions === "function") {
      await this.adminRepository.revokeAllUserSessions(userId);
    }

    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidateUserCache(userId),
    ]);

    if (shouldRevokeSessions) {
      await disconnectUserSockets(userId, {
        reason: "account-updated",
        message: "Sesi Anda berakhir karena data akun berubah. Silakan login kembali.",
      });
    }

    if (this.auditService) {
      const { previousData, newData } = this._buildAuditDiff(previousUser, updated, updatePayload);
      await this.auditService.log(
        "UPDATE_USER",
        adminId || userId,
        userId,
        "Admin memperbarui data user.",
        req,
        {
          targetType: AUDIT_TARGET_TYPE.USER,
          previousData,
          newData,
        },
      );
    }

    return updated;
  }

  /**
   * Membuat diff audit hanya untuk field yang berubah.
   * Password hanya ditandai berubah, nilai mentah/hash tidak pernah dicatat.
   */
  _buildAuditDiff(previousUser, updatedUser, updatePayload) {
    const previousData = {};
    const newData = {};

    for (const field of AUDIT_FIELDS) {
      const oldValue = previousUser?.[field];
      const newValue = updatedUser?.[field] ?? updatePayload[field];
      if (oldValue !== newValue) {
        previousData[field] = oldValue ?? null;
        newData[field] = newValue ?? null;
      }
    }

    if (updatePayload.password) {
      newData.passwordChanged = true;
    }

    return { previousData, newData };
  }
}
