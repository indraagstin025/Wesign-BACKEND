import crypto from "node:crypto";
import UserError from "../../errors/UserError.js";
import CommonError from "../../errors/CommonError.js";
import { invalidateAuthUserCache } from "../../middleware/authMiddleware.js";
import { invalidate } from "../../lib/cache.js";
import { 
  profileCacheKey, 
  quotaCacheKey,
  userPicturesCacheKey 
} from "./UserCacheHelper.js";

export class UserProfileUseCases {
  /**
   * @param {import('./UserUseCases.js').UserUseCases} context 
   */
  constructor(context) {
    this.context = context;
  }

  /**
   * Update data teks user (Tanpa ganti foto).
   */
  async updateUserProfile(userId, profileData) {
    const allowedUpdates = {};
    if (profileData.name !== undefined) allowedUpdates.name = profileData.name;
    if (profileData.phoneNumber !== undefined) allowedUpdates.phoneNumber = profileData.phoneNumber;
    if (profileData.title !== undefined) allowedUpdates.title = profileData.title;
    if (profileData.address !== undefined) allowedUpdates.address = profileData.address;

    if (Object.keys(allowedUpdates).length === 0) {
      // Tidak ada perubahan, return profile saat ini
      return this.context.queryUseCases.getMyProfile(userId);
    }

    const updated = await this.context.userRepository.update(userId, allowedUpdates);

    await Promise.all([
      invalidateAuthUserCache(userId),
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
    const existingPicture = await this.context.userRepository.findProfilePictureByHash(userId, hash);

    if (existingPicture) {
      if (existingPicture.isActive) {
        throw UserError.DuplicateProfilePicture("Foto profil ini sudah digunakan dan sedang aktif.");
      }
      await this.context.userRepository.deactivateOtherProfilePictures(userId, existingPicture.id);
      await this.context.userRepository.setProfilePictureActive(existingPicture.id);
      allowedUpdates.profilePictureUrl = existingPicture.url;
      await this.context.userRepository.update(userId, allowedUpdates);

      await Promise.all([
        invalidateAuthUserCache(userId),
        invalidate(userPicturesCacheKey(userId)),
      ]);

      return this.context.queryUseCases.getFullUserProfileData(userId);
    }

    const filePath = await this.context.fileStorage.uploadProfilePicture(file, userId);
    if (!filePath) {
      throw CommonError.ServiceUnavailable("Layanan penyimpanan file gagal.");
    }

    try {
      const newPicture = await this.context.userRepository.createProfilePicture(userId, {
        url: filePath,
        hash,
        isActive: true,
      });

      await this.context.userRepository.deactivateOtherProfilePictures(userId, newPicture.id);

      allowedUpdates.profilePictureUrl = newPicture.url;

      await this.context.userRepository.update(userId, allowedUpdates);
    } catch (err) {
      await this.context.fileStorage.deleteFile(filePath).catch((cleanupErr) => {
        console.warn(`[UserService] Gagal cleanup orphan profile picture ${filePath}: ${cleanupErr.message}`);
      });
      throw err;
    }

    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidate(userPicturesCacheKey(userId)),
    ]);

    return this.context.queryUseCases.getFullUserProfileData(userId);
  }

  /**
   * Menggunakan kembali foto lama dari history.
   */
  async updateUserProfileWithOldPicture(userId, profileData, profilePictureId) {
    const picture = await this.context.userRepository.findProfilePictureById(userId, profilePictureId);
    if (!picture) {
      throw UserError.PictureNotFound();
    }

    await this.context.userRepository.deactivateOtherProfilePictures(userId, picture.id);
    await this.context.userRepository.setProfilePictureActive(picture.id);

    const allowedUpdates = { ...profileData };
    allowedUpdates.profilePictureUrl = picture.url;

    await this.context.userRepository.update(userId, allowedUpdates);

    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidate(userPicturesCacheKey(userId)),
    ]);

    return this.context.queryUseCases.getFullUserProfileData(userId);
  }

  /**
   * Menghapus foto profil dari storage dan database.
   */
  async deleteUserProfilePicture(userId, pictureId) {
    const picture = await this.context.userRepository.findProfilePictureById(userId, pictureId);
    if (!picture) {
      throw UserError.PictureNotFound();
    }
    if (picture.isActive) {
      throw UserError.CannotDeleteActivePicture();
    }

    // Hapus dari storage dulu (kalau gagal, DB masih konsisten)
    await this.context.fileStorage.deleteFile(picture.url);

    // Atomic delete
    await this.context.userRepository.deletePictureInTransaction(userId, pictureId, picture.isActive);

    await Promise.all([
      invalidate(profileCacheKey(userId)),
      invalidate(userPicturesCacheKey(userId)),
    ]);

    return this.context.queryUseCases.getFullUserProfileData(userId);
  }
}
