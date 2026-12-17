import UserError from "../../errors/UserError.js";
import { AVATAR_LIMITS, DOCUMENT_LIMITS, USER_QUOTAS } from "../../config/constants.js";
import { cacheAside } from "../../lib/cache.js";
import { 
  PROFILE_CACHE_TTL_SECONDS, 
  QUOTA_CACHE_TTL_SECONDS, 
  profileCacheKey, 
  quotaCacheKey,
  userPicturesCacheKey 
} from "./UserCacheHelper.js";

export class UserQueryUseCases {
  /**
   * @param {import('./UserUseCases.js').UserUseCases} context 
   */
  constructor(context) {
    this.context = context;
  }

  /**
   * [BARU] Mendapatkan data user berdasarkan ID.
   * Digunakan sebagai facade untuk repository agar service lain tidak mengakses repo langsung.
   * @param {string} userId
   */
  async findById(userId) {
    return await this.context.userRepository.findById(userId);
  }


  /**
   * Mengambil profil user login.
   * Mengubah path file menjadi Public URL bersih.
   * [NOTE] Data 'userStatus' otomatis terbawa karena
   * update pada PrismaUserRepository.
   */
  async getMyProfile(userId) {
    return cacheAside(
      profileCacheKey(userId),
      async () => {
        const user = await this.context.userRepository.findById(userId);
        if (!user) {
          throw UserError.NotFound();
        }
        if (user.profilePictureUrl) {
          user.profilePictureUrl = this.context.fileStorage.getPublicUrl(user.profilePictureUrl);
        }
        return user;
      },
      PROFILE_CACHE_TTL_SECONDS,
    );
  }

  /**
   * Mengambil history foto profil dengan URL Public.
   * Jumlah item per response dibatasi agar history tidak membengkak.
   *
   * @param {string} userId
   * @param {number} page
   * @param {number} limit
   */
  async getUserProfilePictures(userId, page = 1, limit = AVATAR_LIMITS.HISTORY_DEFAULT_LIMIT) {
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const safeLimit = Number.isInteger(limit) && limit > 0
      ? Math.min(limit, AVATAR_LIMITS.HISTORY_MAX_LIMIT)
      : AVATAR_LIMITS.HISTORY_DEFAULT_LIMIT;

    return cacheAside(
      userPicturesCacheKey(userId, safePage, safeLimit),
      async () => {
        const picturesFromDb = await this.context.userRepository.findAllProfilePictures(
          userId,
          safePage,
          safeLimit,
        );

        if (!picturesFromDb || picturesFromDb.length === 0) {
          return [];
        }

        const picturesWithPublicUrls = picturesFromDb.map((picture) => {
          return {
            ...picture,
            url: this.context.fileStorage.getPublicUrl(picture.url),
          };
        });

        return picturesWithPublicUrls;
      },
      5 * 60, // 5 menit
    );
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
    const user = await this.context.userRepository.findById(userId);
    if (!user) throw UserError.NotFound();

    const limits = {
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

    const usage = await this.context.userRepository.getUserUsageStats(userId);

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
}
