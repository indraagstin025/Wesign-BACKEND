import crypto from "crypto";
import UserError from "../errors/UserError.js";
import CommonError from "../errors/CommonError.js";
import { DOCUMENT_LIMITS, USER_QUOTAS } from "../config/constants.js";
import { invalidateAuthUserCache } from "../middleware/authMiddleware.js";
import { cacheAside, invalidate } from "../lib/cache.js";

/**
 * [Redis P1-4] Cache key + TTL untuk profile & quota.
 *
 * Profile (`user:profile:{userId}`) — TTL 5 menit. Invalidate saat user
 *   update profile sendiri (name/phone/title/address/picture).
 *
 * Quota (`user:quota:{userId}`) — TTL 60 detik. Berisi `userStatus` + counts
 *   (ownedGroups, personalDocuments). Counts berubah dari banyak entry point
 *   (create/delete document, create/delete group), jadi pakai TTL pendek
 *   instead of explicit invalidation di setiap mutation. User akan lihat
 *   data agak lag tapi tidak signifikan untuk UX.
 *
 * Untuk update quota immediately effective (mis. setelah create document
 * langsung tampilkan quota baru), caller bisa panggil `invalidateUserQuotaCache(userId)`.
 */
const PROFILE_CACHE_TTL_SECONDS = 5 * 60;
const QUOTA_CACHE_TTL_SECONDS = 60;
const profileCacheKey = (userId) => `user:profile:${userId}`;
const quotaCacheKey = (userId) => `user:quota:${userId}`;

/**
 * Helper public — invalidate cache profile + quota sekaligus.
 * Berguna untuk caller external (mis. adminService, documentService).
 *
 * @param {string} userId
 */
export const invalidateUserCache = async (userId) => {
  if (!userId) return;
  await Promise.all([
    invalidate(profileCacheKey(userId)),
    invalidate(quotaCacheKey(userId)),
  ]);
};

/**
 * Helper public — invalidate quota cache saja (untuk mutation yang
 * affect counters tapi tidak profile).
 *
 * @param {string} userId
 */
export const invalidateUserQuotaCache = async (userId) => {
  if (!userId) return;
  await invalidate(quotaCacheKey(userId));
};

export class UserService {
  constructor(userRepository, fileStorage) {
    if (!userRepository || !fileStorage) {
      throw CommonError.InternalServerError("Dependensi untuk UserService tidak lengkap.");
    }
    this.userRepository = userRepository;
    this.fileStorage = fileStorage;
  }

  /**
   * [BARU] Mendapatkan data user berdasarkan ID.
   * Digunakan sebagai facade untuk repository agar service lain tidak mengakses repo langsung.
   * @param {string} userId
   */
  async findById(userId) {
    return await this.userRepository.findById(userId);
  }

  /**
   * Mengambil profil user login.
   * Mengubah path file menjadi Public URL bersih.
   * [NOTE] Data 'userStatus' dan 'premiumUntil' otomatis terbawa karena
   * update pada PrismaUserRepository.
   *
   * [Redis P1-4] Cache 5 menit di key `user:profile:{userId}`. Mutation
   *   profile via `updateUserProfile*` / `deleteUserProfilePicture` /
   *   admin update akan invalidate cache.
   */
  async getMyProfile(userId) {
    return cacheAside(
      profileCacheKey(userId),
      async () => {
        const user = await this.userRepository.findById(userId);
        if (!user) {
          throw UserError.NotFound();
        }
        return user;
      },
      PROFILE_CACHE_TTL_SECONDS,
    );
  }

  /**
   * Update data teks user (Tanpa ganti foto).
   *
   * [BE-19] Sebelumnya: `await update()` (write) + `return this.getMyProfile()`
   *   (read DB lagi) = 2 DB query per profile update.
   *   Sekarang: pakai hasil return dari `userRepository.update()` yang sudah
   *   include semua field profile (lihat select di PrismaUserRepository.update).
   *   = 1 DB query saja, hemat 1 round-trip per profile update.
   */
  async updateUserProfile(userId, profileData) {
    const allowedUpdates = {};
    if (profileData.name !== undefined) allowedUpdates.name = profileData.name;
    if (profileData.phoneNumber !== undefined) allowedUpdates.phoneNumber = profileData.phoneNumber;
    if (profileData.title !== undefined) allowedUpdates.title = profileData.title;
    if (profileData.address !== undefined) allowedUpdates.address = profileData.address;

    if (Object.keys(allowedUpdates).length === 0) {
      // Tidak ada perubahan, return profile saat ini
      return this.getMyProfile(userId);
    }

    // [BE-19] update() di repo sudah return field lengkap via select.
    // Tidak perlu re-fetch via getMyProfile().
    const updated = await this.userRepository.update(userId, allowedUpdates);

    // [BE-15] Invalidate auth cache supaya `name`/`email` change immediately effective
    //   di authMiddleware (tidak perlu nunggu TTL 5 menit).
    // [Redis P1-4] Invalidate juga profile + quota cache sekaligus.
    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidate(profileCacheKey(userId)),
      invalidate(quotaCacheKey(userId)),
    ]);

    return updated;
  }

  /**
   * Upload foto baru ke bucket 'avatar' (Public) dan update profil.
   */
  async updateUserProfileWithNewPicture(userId, profileData, file) {
    const allowedUpdates = {};
    if (profileData.name !== undefined) allowedUpdates.name = profileData.name;
    if (profileData.phoneNumber !== undefined) allowedUpdates.phoneNumber = profileData.phoneNumber;
    if (profileData.title !== undefined) allowedUpdates.title = profileData.title;
    if (profileData.address !== undefined) allowedUpdates.address = profileData.address;

    if (!file || !file.buffer) {
      throw CommonError.BadRequest("File untuk diunggah tidak valid atau tidak ada.");
    }

    const hash = crypto.createHash("sha256").update(file.buffer).digest("hex");
    const existingPicture = await this.userRepository.findProfilePictureByHash(userId, hash);

    if (existingPicture) {
      await this.userRepository.deactivateOtherProfilePictures(userId, existingPicture.id);
      await this.userRepository.setProfilePictureActive(existingPicture.id);
      allowedUpdates.profilePictureUrl = existingPicture.url;
      await this.userRepository.update(userId, allowedUpdates);

      await Promise.all([
        invalidateAuthUserCache(userId),
        invalidate(profileCacheKey(userId)),
        invalidate(`user:pictures:${userId}`),
      ]);

      return this.getFullUserProfileData(userId);
    }

    const filePath = await this.fileStorage.uploadProfilePicture(file, userId);
    if (!filePath) {
      throw CommonError.ServiceUnavailable("Layanan penyimpanan file gagal.");
    }

    try {
      const newPicture = await this.userRepository.createProfilePicture(userId, {
        url: filePath,
        hash,
        isActive: true,
      });

      await this.userRepository.deactivateOtherProfilePictures(userId, newPicture.id);

      allowedUpdates.profilePictureUrl = newPicture.url;

      await this.userRepository.update(userId, allowedUpdates);
    } catch (err) {
      await this.fileStorage.deleteFile(filePath).catch((cleanupErr) => {
        console.warn(`[UserService] Gagal cleanup orphan profile picture ${filePath}: ${cleanupErr.message}`);
      });
      throw err;
    }

    // [BE-15] Invalidate auth cache (`name`/`email` mungkin ikut berubah).
    // [Redis P1-4] + profile cache (URL picture berubah).
    // [Redis P3-5] + picture history cache (item baru ditambah).
    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidate(profileCacheKey(userId)),
      invalidate(`user:pictures:${userId}`),
    ]);

    return this.getFullUserProfileData(userId);
  }

  /**
   * Menggunakan kembali foto lama dari history.
   */
  async updateUserProfileWithOldPicture(userId, profileData, profilePictureId) {
    const picture = await this.userRepository.findProfilePictureById(userId, profilePictureId);
    if (!picture) {
      throw UserError.PictureNotFound();
    }

    await this.userRepository.deactivateOtherProfilePictures(userId, picture.id);
    await this.userRepository.setProfilePictureActive(picture.id);

    const allowedUpdates = { ...profileData };
    allowedUpdates.profilePictureUrl = picture.url;

    await this.userRepository.update(userId, allowedUpdates);

    // [BE-15] Invalidate auth cache (`name`/`email` mungkin ikut berubah).
    // [Redis P1-4] + profile cache (URL picture berubah).
    // [Redis P3-5] + picture history cache (isActive flag berubah antar items).
    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidate(profileCacheKey(userId)),
      invalidate(`user:pictures:${userId}`),
    ]);

    return this.getFullUserProfileData(userId);
  }

  /**
   * Mengambil history foto profil dengan URL Public.
   *
   * [Redis P3-5] Cache 5 menit di key `user:pictures:{userId}`.
   *   Picture history rarely changes (upload baru, delete, set active).
   *   Mutation invalidate via mutation hooks di method
   *   updateUserProfileWithNewPicture / WithOldPicture / deleteUserProfilePicture.
   */
  async getUserProfilePictures(userId) {
    return cacheAside(
      `user:pictures:${userId}`,
      async () => {
        const picturesFromDb = await this.userRepository.findAllProfilePictures(userId);

        if (!picturesFromDb || picturesFromDb.length === 0) {
          return [];
        }

        const picturesWithPublicUrls = picturesFromDb.map((picture) => {
          return {
            ...picture,
            url: this.fileStorage.getPublicUrl(picture.url),
          };
        });

        return picturesWithPublicUrls;
      },
      5 * 60, // 5 menit
    );
  }

  /**
   * Menghapus foto profil dari storage dan database.
   *
   * [BE-24] Sebelumnya `deleteProfilePicture` (deleteMany non-transactional).
   *   Race risk: kalau guard `CannotDeleteActivePicture` di-bypass (race window
   *   antara cek isActive di service dengan deleteMany di repo), bisa state
   *   inkonsisten — picture row hilang tapi `user.profilePictureUrl` masih
   *   reference ID yang sudah deleted.
   *
   *   Sekarang pakai `deletePictureInTransaction` yang atomic:
   *   - Hapus picture row
   *   - Bila isActive (defense-in-depth, walau guard di atas seharusnya cegah),
   *     clear user.profilePictureUrl ke null dalam transaksi yang sama
   */
  async deleteUserProfilePicture(userId, pictureId) {
    const picture = await this.userRepository.findProfilePictureById(userId, pictureId);
    if (!picture) {
      throw UserError.PictureNotFound();
    }
    if (picture.isActive) {
      throw UserError.CannotDeleteActivePicture();
    }

    // Hapus dari storage dulu (kalau gagal, DB masih konsisten)
    await this.fileStorage.deleteFile(picture.url);

    // [BE-24] Atomic delete + (kalau perlu) clear profilePictureUrl di user
    await this.userRepository.deletePictureInTransaction(userId, pictureId, picture.isActive);

    // [Redis P1-4] Profile cache stale — picture history berubah.
    // [Redis P3-5] Picture list cache stale.
    await Promise.all([
      invalidate(profileCacheKey(userId)),
      invalidate(`user:pictures:${userId}`),
    ]);

    return this.getFullUserProfileData(userId);
  }

  /**
   * Helper untuk mengambil data lengkap (User + History Foto).
   */
  async getFullUserProfileData(userId) {
    const userProfile = await this.getMyProfile(userId);
    const pictureHistory = await this.getUserProfilePictures(userId);

    return {
      user: userProfile,
      profilePictures: pictureHistory,
    };
  }

  /**
   * [QUOTA] Mengambil informasi quota dan usage untuk user.
   * Digunakan oleh Frontend untuk menampilkan limit & progress bar.
   *
   * [Redis P1-4] Cache 60 detik di key `user:quota:{userId}`. TTL pendek
   *   sengaja dipilih supaya tidak perlu invalidate dari banyak entry point
   *   (create/delete document, create/delete group, dll) — user akan lihat
   *   counter terlambat max 1 menit, acceptable trade-off untuk progress bar.
   *
   * @param {string} userId
   * @returns {Promise<Object>} Quota info dengan limits dan current usage
   */
  async getUserQuota(userId) {
    return cacheAside(
      quotaCacheKey(userId),
      () => this._buildUserQuota(userId),
      QUOTA_CACHE_TTL_SECONDS,
    );
  }

  /**
   * @private
   * Build quota object dari DB. Dipanggil oleh `getUserQuota` pada cache miss.
   */
  async _buildUserQuota(userId) {
    const user = await this.userRepository.findById(userId);
    if (!user) throw UserError.NotFound();

    const limits = {
      // Backward-compatible alias untuk dokumen tunggal (personal/group).
      maxFileSize: DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE,
      maxFileSizeLabel: `${Math.round(DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE / (1024 * 1024))} MB`,
      maxPersonalFileSize: DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE,
      maxPersonalFileSizeLabel: `${Math.round(DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE / (1024 * 1024))} MB`,
      maxGroupFileSize: DOCUMENT_LIMITS.GROUP_MAX_FILE_SIZE,
      maxGroupFileSizeLabel: `${Math.round(DOCUMENT_LIMITS.GROUP_MAX_FILE_SIZE / (1024 * 1024))} MB`,
      maxPackageFileSize: DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE,
      maxPackageFileSizeLabel: `${Math.round(DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE / (1024 * 1024))} MB`,
      maxVersionsPerDocument: DOCUMENT_LIMITS.MAX_VERSION_LIMIT,
      maxOwnedGroups: USER_QUOTAS.MAX_OWNED_GROUPS,
      maxMembersPerGroup: USER_QUOTAS.MAX_MEMBERS_PER_GROUP,
      maxDocsPerGroup: USER_QUOTAS.MAX_DOCS_PER_GROUP,
      maxDocsPerPackage: DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS,
      maxPersonalDocs: USER_QUOTAS.MAX_PERSONAL_DOCS,
    };

    const usage = await this.userRepository.getUserUsageStats(userId);

    const ownedGroupsCount = usage.ownedGroupsCount || 0;
    const personalDocsCount = usage.personalDocsCount || 0;

    return {
      userStatus: user.userStatus,
      limits,
      usage: {
        ownedGroups: ownedGroupsCount,
        totalPersonalDocuments: personalDocsCount,
      },

      quotaPercentages: {
        ownedGroups: Math.round((ownedGroupsCount / limits.maxOwnedGroups) * 100),
        personalDocuments: Math.round((personalDocsCount / limits.maxPersonalDocs) * 100),
      },
    };
  }

  /**
   * [BARU] Update status Tour Progress user.
   * @param {string} userId
   * @param {string} tourKey - ID unik untuk tour (misal: 'dashboard_intro')
   */
  async updateTourProgress(userId, tourKey) {
    const user = await this.userRepository.findById(userId);
    if (!user) throw UserError.NotFound();

    const currentProgress = user.tourProgress || {};

    const newProgress = {
      ...currentProgress,
      [tourKey]: true,
    };

    await this.userRepository.update(userId, {
      tourProgress: newProgress,
    });

    return newProgress;
  }
  /**
   * [BARU] Membuat laporan user baru.
   */
  async createReport(userId, { title, description }) {
    if (!title || !description) {
      throw CommonError.BadRequest("Judul dan deskripsi laporan wajib diisi.");
    }
    return this.userRepository.createUserReport(userId, { title, description });
  }
}
