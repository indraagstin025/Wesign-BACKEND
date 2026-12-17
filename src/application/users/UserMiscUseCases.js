import UserError from "../../errors/UserError.js";
import CommonError from "../../errors/CommonError.js";
import { invalidateAuthUserCache } from "../../middleware/authMiddleware.js";
import { AVATAR_LIMITS, AUDIT_TARGET_TYPE } from "../../config/constants.js";

// eslint-disable-next-line no-control-regex -- sengaja menolak karakter kontrol
const CONTROL_CHARS_REGEX = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/;

export class UserMiscUseCases {
  /**
   * @param {import('./UserUseCases.js').UserUseCases} context 
   */
  constructor(context) {
    this.context = context;
  }

  /**
   * Update status Tour Progress user.
   *
   * Penggabungan dilakukan di repository dengan row lock agar dua request
   * paralel tidak saling menimpa key yang sudah ada.
   *
   * @param {string} userId
   * @param {string} tourKey - ID unik untuk tour (misal: 'dashboard_intro')
   * @param {object|null} req
   */
  async updateTourProgress(userId, tourKey, req = null) {
    if (typeof tourKey !== "string" || !/^[a-z0-9_]{1,64}$/.test(tourKey)) {
      throw CommonError.BadRequest("tourKey tidak valid.");
    }

    const newProgress = await this.context.userRepository.mergeTourProgress(
      userId,
      tourKey,
      AVATAR_LIMITS.MAX_TOUR_KEYS,
    );
    if (!newProgress) throw UserError.NotFound();

    await invalidateAuthUserCache(userId);

    if (this.context.auditService) {
      await this.context.auditService.log(
        "UPDATE_USER",
        userId,
        userId,
        "User memperbarui status tour.",
        req,
        {
          targetType: AUDIT_TARGET_TYPE.USER,
          newData: { tourKey, tourProgress: newProgress },
        },
      );
    }

    return newProgress;
  }

  /**
   * Membuat laporan user baru.
   */
  async createReport(userId, { title, description } = {}, req = null) {
    const cleanTitle = typeof title === "string" ? title.trim() : "";
    const cleanDescription = typeof description === "string" ? description.trim() : "";

    if (!cleanTitle || !cleanDescription) {
      throw CommonError.BadRequest("Judul dan deskripsi laporan wajib diisi.");
    }
    if (cleanTitle.length > 200) {
      throw CommonError.BadRequest("Judul laporan maksimal 200 karakter.");
    }
    if (cleanDescription.length > 5000) {
      throw CommonError.BadRequest("Deskripsi laporan maksimal 5.000 karakter.");
    }
    if (!CONTROL_CHARS_REGEX.test(cleanTitle) || !CONTROL_CHARS_REGEX.test(cleanDescription)) {
      throw CommonError.BadRequest("Laporan mengandung karakter kontrol yang tidak valid.");
    }

    const report = await this.context.userRepository.createUserReport(userId, {
      title: cleanTitle,
      description: cleanDescription,
    });

    if (this.context.auditService) {
      await this.context.auditService.log(
        "CREATE_USER_REPORT",
        userId,
        userId,
        "User membuat laporan baru.",
        req,
        {
          targetType: AUDIT_TARGET_TYPE.USER,
          newData: { reportId: report.id, title: cleanTitle },
        },
      );
    }

    return report;
  }
}
