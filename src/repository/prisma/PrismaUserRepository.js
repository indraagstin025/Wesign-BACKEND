import UserRepository from "../interface/UserRepository.js";
import bcrypt from "bcrypt";
import UserError from "../../errors/UserError.js";
import CommonError from "../../errors/CommonError.js";
import { normalizeEmail } from "../../utils/emailHelper.js";
import { AVATAR_LIMITS } from "../../config/constants.js";
import { PROFILE_UPDATE_FIELDS } from "../../application/users/UserProfileDTO.js";
import { DocumentScope, scopeToWhere } from "../../domain/DocumentScope.js";

const PROFILE_UPDATE_ALLOWLIST = new Set([
  ...PROFILE_UPDATE_FIELDS,
  "profilePictureUrl",
  "tourProgress",
]);

/**
 * @description Implementasi UserRepository menggunakan Prisma.
 * @extends UserRepository
 */
class PrismaUserRepository extends UserRepository {
  /**
   * @param {PrismaClient} prismaClient - Instance Prisma yang di-inject.
   */
  constructor(prismaClient) {
    super();
    if (!prismaClient) {
      throw CommonError.InternalServerError("PrismaClient harus disediakan.");
    }
    this.prisma = prismaClient;
  }

  /**
   * @description Membuat pengguna baru. Menerjemahkan error P2002 dari Prisma.
   */
  async createUser(userData) {
    try {
      const hashedPassword = await bcrypt.hash(userData.password, 12);
      return await this.prisma.user.create({
        data: {
          name: userData.name,
          email: normalizeEmail(userData.email),
          password: hashedPassword,
        },
        select: { id: true, name: true, email: true, createdAt: true },
      });
    } catch (error) {
      if (error.code === "P2002") {
        throw UserError.DuplicateEmail();
      }
      throw error;
    }
  }

  /**
   * @description Mencari satu pengguna berdasarkan ID.
   */
  async findById(id) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        phoneNumber: true,
        title: true,
        company: true,
        address: true,
        profilePictureUrl: true,
        isSuperAdmin: true,
        userStatus: true,
        tourProgress: true,
        deletedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return user;
  }

  /**
   * @description Mengambil banyak pengguna berdasarkan array ID.
   * Dipakai oleh NotificationService untuk batch fetch signer data.
   * @param {object} query - Prisma-style query object { where, select }
   * @returns {Promise<object[]>}
   */
  async findMany(query = {}) {
    return this.prisma.user.findMany(query);
  }

  /**
   * @description Mengambil semua pengguna.
   */
  async findAll() {
    return this.prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        isSuperAdmin: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });
  }

  /**
   * @description Memperbarui data pengguna. Menerjemahkan error P2025 dari Prisma.
   *
   * Defense-in-depth: repository ini hanya untuk mutasi profil user sendiri.
   * Field di luar allowlist ditolak, walaupun pemanggil lupa menyaring.
   */
  async update(id, userData) {
    if (!userData || typeof userData !== "object") {
      throw CommonError.BadRequest("Data update user tidak valid.");
    }

    const rejectedFields = Object.keys(userData).filter(
      (field) => !PROFILE_UPDATE_ALLOWLIST.has(field),
    );
    if (rejectedFields.length > 0) {
      throw CommonError.BadRequest(
        `Field tidak diizinkan untuk diperbarui: ${rejectedFields.join(", ")}.`,
      );
    }

    try {
      return await this.prisma.user.update({
        where: { id },
        data: { ...userData },
        select: {
          id: true,
          email: true,
          name: true,
          phoneNumber: true,
          title: true,
          company: true,
          address: true,
          profilePictureUrl: true,
          userStatus: true,
          tourProgress: true,
          updatedAt: true,
        },
      });
    } catch (error) {
      if (error.code === "P2025") {
        throw UserError.NotFound(`User dengan ID ${id} untuk diupdate tidak ditemukan.`);
      }
      throw error;
    }
  }

  /**
   * Menggabungkan satu tour key dengan progress yang sudah ada secara atomik.
   * Row user dikunci agar dua request paralel tidak saling menimpa.
   *
   * @param {string} userId
   * @param {string} tourKey
   * @param {number} maxKeys
   * @returns {Promise<object|null>}
   */
  async mergeTourProgress(userId, tourKey, maxKeys = AVATAR_LIMITS.MAX_TOUR_KEYS) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw`
        SELECT "tour_progress"
        FROM "users"
        WHERE "id" = ${userId}::uuid
        FOR UPDATE
      `;

      if (!rows || rows.length === 0) {
        return null;
      }

      const rawProgress = rows[0].tour_progress;
      const currentProgress =
        rawProgress && typeof rawProgress === "object" && !Array.isArray(rawProgress)
          ? rawProgress
          : {};

      if (
        !Object.prototype.hasOwnProperty.call(currentProgress, tourKey) &&
        Object.keys(currentProgress).length >= maxKeys
      ) {
        throw UserError.TourProgressLimitReached(maxKeys);
      }

      const mergedProgress = {
        ...currentProgress,
        [tourKey]: true,
      };

      await tx.user.update({
        where: { id: userId },
        data: { tourProgress: mergedProgress },
      });

      return mergedProgress;
    });
  }

  /**
   * Menyimpan foto profil baru dan langsung mengaktifkannya dalam satu
   * transaksi. Row user dikunci agar satu user hanya punya satu foto aktif
   * meskipun ada request paralel.
   *
   * @param {string} userId
   * @param {{ url: string, hash: string }} pictureData
   * @param {object} profileUpdates - field teks profil yang ikut diubah
   */
  async createProfilePictureAndActivate(userId, pictureData, profileUpdates = {}) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this._lockUserRow(tx, userId);

        const pictureCount = await tx.userProfilePicture.count({ where: { userId } });
        if (pictureCount >= AVATAR_LIMITS.MAX_PICTURES) {
          throw UserError.ProfilePictureQuotaReached(AVATAR_LIMITS.MAX_PICTURES);
        }

        const duplicate = await tx.userProfilePicture.findFirst({
          where: { userId, hash: pictureData.hash },
        });
        if (duplicate) {
          throw UserError.DuplicateProfilePicture();
        }

        await tx.userProfilePicture.updateMany({
          where: { userId },
          data: { isActive: false },
        });

        const picture = await tx.userProfilePicture.create({
          data: {
            userId,
            url: pictureData.url,
            hash: pictureData.hash,
            isActive: true,
          },
        });

        await tx.user.update({
          where: { id: userId },
          data: {
            ...this._pickProfileUpdates(profileUpdates),
            profilePictureUrl: picture.url,
          },
        });

        return picture;
      });
    } catch (error) {
      if (error.code === "P2002") {
        throw UserError.DuplicateProfilePicture();
      }
      throw error;
    }
  }

  /**
   * Mengaktifkan foto lama milik user dalam satu transaksi.
   *
   * @param {string} userId
   * @param {string} pictureId
   * @param {object} profileUpdates - field teks profil yang ikut diubah
   * @returns {Promise<object|null>} foto yang diaktifkan, atau null jika tidak ditemukan
   */
  async selectProfilePictureForUser(userId, pictureId, profileUpdates = {}) {
    return this.prisma.$transaction(async (tx) => {
      await this._lockUserRow(tx, userId);

      const picture = await tx.userProfilePicture.findFirst({
        where: { id: pictureId, userId },
      });
      if (!picture) return null;

      await tx.userProfilePicture.updateMany({
        where: { userId, id: { not: pictureId } },
        data: { isActive: false },
      });

      const activatedPicture = await tx.userProfilePicture.update({
        where: { id: pictureId },
        data: { isActive: true },
      });

      await tx.user.update({
        where: { id: userId },
        data: {
          ...this._pickProfileUpdates(profileUpdates),
          profilePictureUrl: activatedPicture.url,
        },
      });

      return activatedPicture;
    });
  }

  /**
   * Menghapus foto non-aktif milik user dalam satu transaksi. Pemeriksaan
   * status aktif dilakukan ulang di dalam transaksi agar tidak ada race
   * antara pengecekan use case dan operasi delete.
   *
   * @param {string} userId
   * @param {string} pictureId
   * @returns {Promise<object|null>}
   */
  async deleteProfilePictureForUser(userId, pictureId) {
    return this.prisma.$transaction(async (tx) => {
      await this._lockUserRow(tx, userId);

      const picture = await tx.userProfilePicture.findFirst({
        where: { id: pictureId, userId },
      });
      if (!picture) return null;

      if (picture.isActive) {
        throw UserError.CannotDeleteActivePicture();
      }

      await tx.userProfilePicture.delete({ where: { id: pictureId } });
      return picture;
    });
  }

  /**
   * @description Menyimpan data foto profil baru ke database.
   */
  async createProfilePicture(userId, pictureData) {
    return this.prisma.userProfilePicture.create({
      data: {
        userId,
        url: pictureData.url,
        hash: pictureData.hash,
        isActive: pictureData.isActive ?? false,
      },
    });
  }

  /**
   * @description Mencari foto profil berdasarkan hash file.
   */
  async findProfilePictureByHash(userId, hash) {
    return this.prisma.userProfilePicture.findFirst({ where: { userId, hash } });
  }

  /**
   * @description Mencari foto profil berdasarkan ID-nya.
   */
  async findProfilePictureById(userId, pictureId) {
    return this.prisma.userProfilePicture.findFirst({ where: { id: pictureId, userId } });
  }

  /**
   * @description Menonaktifkan semua foto profil lain.
   */
  async deactivateOtherProfilePictures(userId, activePictureId) {
    return this.prisma.userProfilePicture.updateMany({
      where: { userId, id: { not: activePictureId } },
      data: { isActive: false },
    });
  }

  /**
   * @description Mengaktifkan sebuah foto profil.
   */
  async setProfilePictureActive(pictureId, userId = null) {
    return this.prisma.userProfilePicture.update({
      where: userId ? { id: pictureId, userId } : { id: pictureId },
      data: { isActive: true },
    });
  }

  /**
   * @description Mengambil riwayat foto profil pengguna dengan pagination.
   */
  async findAllProfilePictures(userId, page = 1, limit = AVATAR_LIMITS.HISTORY_DEFAULT_LIMIT) {
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const safeLimit = Number.isInteger(limit) && limit > 0
      ? Math.min(limit, AVATAR_LIMITS.HISTORY_MAX_LIMIT)
      : AVATAR_LIMITS.HISTORY_DEFAULT_LIMIT;

    return this.prisma.userProfilePicture.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      skip: (safePage - 1) * safeLimit,
      take: safeLimit,
    });
  }

  /**
   * @description Menghapus foto profil menggunakan transaksi.
   */
  async deletePictureInTransaction(userId, pictureId, isActive) {
    return this.prisma.$transaction(async (tx) => {
      await tx.userProfilePicture.deleteMany({ where: { id: pictureId, userId } });
      if (isActive) {
        await tx.user.update({ where: { id: userId }, data: { profilePictureUrl: null } });
      }
    });
  }

  /**
   * @description Menghapus foto profil (metode sederhana).
   */
  async deleteProfilePicture(userId, pictureId) {
    return this.prisma.userProfilePicture.deleteMany({ where: { id: pictureId, userId } });
  }

  /**
   * @description Mengambil statistik penggunaan user untuk quota display.
   * @param {string} userId
   * @returns {Promise<Object>} Stats object dengan count owned groups dan personal docs
   */
  async getUserUsageStats(userId) {
    const [ownedGroupsCount, personalDocsCount] = await Promise.all([
      // Hitung grup yang dimiliki user (sebagai admin)
      this.prisma.group.count({
        where: { adminId: userId },
      }),
      // Hitung dokumen personal dengan scope yang sama seperti daftar dokumen.
      // Scope ini mengecualikan PackageItem dan dokumen grup.
      this.prisma.document.count({
        where: {
          ...scopeToWhere(DocumentScope.personal(userId)),
          deletedAt: null,
        },
      }),
    ]);

    return {
      ownedGroupsCount,
      personalDocsCount,
    };
  }

  async createUserReport(userId, { title, description }) {
    return this.prisma.userReport.create({
      data: {
        userId,
        title,
        description,
        status: "PENDING",
      },
    });
  }

  /**
   * @private
   * Menyaring field teks profil yang boleh ikut dalam transaksi foto.
   */
  _pickProfileUpdates(profileUpdates = {}) {
    const result = {};
    for (const field of PROFILE_UPDATE_FIELDS) {
      if (
        Object.prototype.hasOwnProperty.call(profileUpdates, field) &&
        profileUpdates[field] !== undefined
      ) {
        result[field] = profileUpdates[field];
      }
    }
    return result;
  }

  /**
   * @private
   * Mengunci row user di dalam transaksi PostgreSQL.
   */
  async _lockUserRow(tx, userId) {
    if (typeof tx.$queryRaw !== "function") return;
    await tx.$queryRaw`
      SELECT "id"
      FROM "users"
      WHERE "id" = ${userId}::uuid
      FOR UPDATE
    `;
  }
}

export default PrismaUserRepository;
