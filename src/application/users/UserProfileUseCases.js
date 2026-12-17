import crypto from "node:crypto";
import logger from "../../utils/logger.js";
import UserError from "../../errors/UserError.js";
import CommonError from "../../errors/CommonError.js";
import { invalidateAuthUserCache } from "../../middleware/authMiddleware.js";
import { invalidate, invalidatePattern } from "../../lib/cache.js";
import { processAvatar } from "../../infrastructure/image/avatarProcessor.js";
import { AUDIT_TARGET_TYPE } from "../../config/constants.js";
import { toProfileUpdateDTO } from "./UserProfileDTO.js";
import { 
  profileCacheKey, 
  quotaCacheKey,
  userPicturesCachePattern 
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
  async updateUserProfile(userId, profileData, req = null) {
    const allowedUpdates = toProfileUpdateDTO(profileData);

    if (Object.keys(allowedUpdates).length === 0) {
      // Tidak ada perubahan, return profile saat ini
      return this.context.queryUseCases.getMyProfile(userId);
    }

    const previous = await this.context.userRepository.findById(userId);
    if (!previous) throw UserError.NotFound();

    await this.context.userRepository.update(userId, allowedUpdates);

    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidate(quotaCacheKey(userId)),
    ]);

    await this._auditProfileChange(
      userId,
      previous,
      allowedUpdates,
      req,
      "User memperbarui data profil.",
    );

    return this.context.queryUseCases.getMyProfile(userId);
  }

  /**
   * Upload foto baru ke bucket 'avatar' dan update profil.
   */
  async updateUserProfileWithNewPicture(userId, profileData, file, req = null) {
    const allowedUpdates = toProfileUpdateDTO(profileData);

    if (!file || !file.buffer) {
      throw CommonError.BadRequest("File untuk diunggah tidak valid atau tidak ada.");
    }

    // Fail-closed: buffer asli tidak pernah disimpan. sharp harus berhasil
    // membaca dan me-re-encode file sebagai gambar raster yang valid.
    const processedAvatar = await processAvatar(file.buffer);
    const hash = crypto.createHash("sha256").update(processedAvatar.buffer).digest("hex");

    const previous = await this.context.userRepository.findById(userId);
    if (!previous) throw UserError.NotFound();

    const existingPicture = await this.context.userRepository.findProfilePictureByHash(userId, hash);

    if (existingPicture) {
      if (existingPicture.isActive) {
        throw UserError.DuplicateProfilePicture("Foto profil ini sudah digunakan dan sedang aktif.");
      }

      const activatedPicture = await this.context.userRepository.selectProfilePictureForUser(
        userId,
        existingPicture.id,
        allowedUpdates,
      );
      if (!activatedPicture) throw UserError.PictureNotFound();

      await Promise.all([
        invalidateAuthUserCache(userId),
        invalidatePattern(userPicturesCachePattern(userId)),
      ]);

      await this._auditProfileChange(
        userId,
        previous,
        { ...allowedUpdates, profilePictureUrl: activatedPicture.url },
        req,
        "User memakai kembali foto profil lama.",
      );

      return this.context.queryUseCases.getFullUserProfileData(userId);
    }

    const filePath = await this.context.fileStorage.uploadProfilePicture(
      {
        buffer: processedAvatar.buffer,
        mimetype: processedAvatar.mimetype,
        extension: processedAvatar.extension,
      },
      userId,
    );
    if (!filePath) {
      throw CommonError.ServiceUnavailable("Layanan penyimpanan file gagal.");
    }

    try {
      const newPicture = await this.context.userRepository.createProfilePictureAndActivate(
        userId,
        {
          url: filePath,
          hash,
        },
        allowedUpdates,
      );

      await Promise.all([
        invalidateAuthUserCache(userId),
        invalidatePattern(userPicturesCachePattern(userId)),
      ]);

      await this._auditProfileChange(
        userId,
        previous,
        { ...allowedUpdates, profilePictureUrl: newPicture.url },
        req,
        "User mengunggah foto profil baru.",
      );

      return this.context.queryUseCases.getFullUserProfileData(userId);
    } catch (err) {
      // DB transaction sudah rollback; objek storage harus dibersihkan.
      await this.context.fileStorage.deleteFile(filePath).catch((cleanupErr) => {
        logger.warn(`[UserService] Gagal cleanup orphan profile picture ${filePath}: ${cleanupErr.message}`);
      });
      throw err;
    }
  }

  /**
   * Menggunakan kembali foto lama dari history.
   */
  async updateUserProfileWithOldPicture(userId, profileData, profilePictureId, req = null) {
    const allowedUpdates = toProfileUpdateDTO(profileData);

    const previous = await this.context.userRepository.findById(userId);
    if (!previous) throw UserError.NotFound();

    const picture = await this.context.userRepository.selectProfilePictureForUser(
      userId,
      profilePictureId,
      allowedUpdates,
    );
    if (!picture) {
      throw UserError.PictureNotFound();
    }

    await Promise.all([
      invalidateAuthUserCache(userId),
      invalidatePattern(userPicturesCachePattern(userId)),
    ]);

    await this._auditProfileChange(
      userId,
      previous,
      { ...allowedUpdates, profilePictureUrl: picture.url },
      req,
      "User memilih foto profil lama.",
    );

    return this.context.queryUseCases.getFullUserProfileData(userId);
  }

  /**
   * Menghapus foto profil dari storage dan database.
   */
  async deleteUserProfilePicture(userId, pictureId, req = null) {
    // Database lebih dulu. Jika delete DB gagal, storage tidak tersentuh.
    const picture = await this.context.userRepository.deleteProfilePictureForUser(userId, pictureId);
    if (!picture) {
      throw UserError.PictureNotFound();
    }

    // Best-effort setelah commit. Objek orphan dapat dibersihkan job retensi;
    // baris database tidak boleh menunjuk file yang sudah dihapus.
    await this.context.fileStorage.deleteFile(picture.url).catch((cleanupErr) => {
      logger.warn(`[UserService] Gagal cleanup profile picture ${picture.url}: ${cleanupErr.message}`);
    });

    await Promise.all([
      invalidate(profileCacheKey(userId)),
      invalidatePattern(userPicturesCachePattern(userId)),
    ]);

    await this._auditProfileChange(
      userId,
      { profilePictureUrl: picture.url },
      { deletedPictureId: picture.id },
      req,
      "User menghapus foto profil dari riwayat.",
    );

    return this.context.queryUseCases.getFullUserProfileData(userId);
  }

  /**
   * @private
   * Mencatat perubahan profil dengan diff field yang berubah.
   * Password/hash tidak pernah ikut karena tidak ada di allowlist.
   */
  async _auditProfileChange(userId, previousData, newData, req, description) {
    if (!this.context.auditService) return;

    const changedPrevious = {};
    const changedNew = {};

    for (const [field, newValue] of Object.entries(newData || {})) {
      const oldValue = previousData?.[field];
      if (oldValue !== newValue) {
        changedPrevious[field] = oldValue ?? null;
        changedNew[field] = newValue ?? null;
      }
    }

    if (Object.keys(changedNew).length === 0) return;

    await this.context.auditService.log(
      "UPDATE_USER",
      userId,
      userId,
      description,
      req,
      {
        targetType: AUDIT_TARGET_TYPE.USER,
        previousData: changedPrevious,
        newData: changedNew,
      },
    );
  }
}
