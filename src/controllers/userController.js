import asyncHandler from "../utils/asyncHandler.js";
import { formatAvatarUrl } from "../utils/urlHelper.js";
import { sendSuccess } from "../utils/responseHelper.js";
import CommonError from "../errors/CommonError.js";

/**
 * Membuat instance UserController dengan Dependency Injection.
 * @param {import('../services/userService.js').UserService} userService
 * @returns {Object} Kumpulan method controller untuk manajemen user.
 */
export const createUserController = (userService) => {
  return {
    /**
     * @description Mengambil data profil lengkap dari pengguna yang sedang login.
     * @route   GET /api/users/me
     */
    getMyProfile: asyncHandler(async (req, res, next) => {
      const userId = req.user.id;

      // [PERF] Skip userService.getMyProfile (which does Redis GET for
      // user:profile:{userId}) — authMiddleware sudah fetch data yang sama
      // dari cache key yang identik. Pakai req.userProfile langsung.
      const user = req.userProfile || await userService.getMyProfile(userId);

      if (user) {
        user.profilePictureUrl = formatAvatarUrl(user.profilePictureUrl);
      }

      return sendSuccess(res, "Data profil berhasil diambil.", user);
    }),

    /**
     * @description Memperbarui profil pengguna dan/atau foto profil dengan 3 skenario berbeda.
     * @route   PUT /api/users/me
     */
    updateMyProfile: asyncHandler(async (req, res, next) => {
      const userId = req.user.id;
      const file = req.file;
      const { profilePictureId, ...updateData } = req.body;

      let updatedData;

      // Skenario 1: Tidak ada perubahan
      if (Object.keys(updateData).length === 0 && !file && !profilePictureId) {
        updatedData = await userService.getFullUserProfileData(userId);
      } 
      // Skenario 2, 3, 4: Update dengan Foto Baru / Lama / Teks saja
      else if (file) {
        updatedData = await userService.updateUserProfileWithNewPicture(userId, updateData, file);
      } else if (profilePictureId) {
        updatedData = await userService.updateUserProfileWithOldPicture(userId, updateData, profilePictureId);
      } else {
        const user = await userService.updateUserProfile(userId, updateData);
        const pictures = await userService.getUserProfilePictures(userId);
        updatedData = { user, profilePictures: pictures };
      }

      // Normalisasi URL di dalam object updatedData
      if (updatedData.user) {
        updatedData.user.profilePictureUrl = formatAvatarUrl(updatedData.user.profilePictureUrl);
      } else if (updatedData.profilePictureUrl) {
        // Fallback jika updatedData adalah user object langsung
        updatedData.profilePictureUrl = formatAvatarUrl(updatedData.profilePictureUrl);
      }

      if (updatedData.profilePictures && Array.isArray(updatedData.profilePictures)) {
        updatedData.profilePictures = updatedData.profilePictures.map((pic) => ({
          ...pic,
          url: formatAvatarUrl(pic.url || pic.path || pic.profilePictureUrl),
        }));
      }

      return sendSuccess(res, "Profil berhasil diperbarui.", updatedData);
    }),

    /**
     * @description Mengambil riwayat semua foto profil yang pernah diupload user.
     * @route   GET /api/users/me/pictures
     */
    getProfilePictures: asyncHandler(async (req, res, next) => {
      const userId = req.user.id;
      const pictures = await userService.getUserProfilePictures(userId);

      const formattedPictures = pictures.map((pic) => ({
        ...pic,
        url: formatAvatarUrl(pic.url || pic.path || pic.profilePictureUrl),
      }));

      return sendSuccess(res, "Daftar foto profil berhasil diambil.", formattedPictures);
    }),

    /**
     * @description Menghapus salah satu foto dari riwayat profil.
     * @route   DELETE /api/users/me/pictures/:pictureId
     */
    deleteProfilePicture: asyncHandler(async (req, res, next) => {
      const userId = req.user.id;
      const { pictureId } = req.params;

      const result = await userService.deleteUserProfilePicture(userId, pictureId);

      if (result.user) {
        result.user.profilePictureUrl = formatAvatarUrl(result.user.profilePictureUrl);
      }
      if (result.profilePictures && Array.isArray(result.profilePictures)) {
        result.profilePictures = result.profilePictures.map((pic) => ({
          ...pic,
          url: formatAvatarUrl(pic.url || pic.path || pic.profilePictureUrl),
        }));
      }

      return sendSuccess(res, "Foto profil berhasil dihapus dari history.", result);
    }),

    /**
     * @description Mengambil informasi quota/limit penggunaan user.
     * @route   GET /api/users/me/quota
     */
    getMyQuota: asyncHandler(async (req, res, next) => {
      const userId = req.user.id;
      const quotaData = await userService.getUserQuota(userId);
      return sendSuccess(res, "Data kuota berhasil diambil.", quotaData);
    }),

    /**
     * @description Menandai bahwa user telah menyelesaikan tour/panduan tertentu.
     * @route   PATCH /api/users/me/tour-progress
     */
    updateTourProgress: asyncHandler(async (req, res, next) => {
      const userId = req.user.id;
      const { tourKey } = req.body;

      if (!tourKey) {
        throw CommonError.BadRequest("tourKey wajib diisi.");
      }

      const updatedProgress = await userService.updateTourProgress(userId, tourKey);
      return sendSuccess(res, `Tour '${tourKey}' berhasil disimpan.`, updatedProgress);
    }),

    /**
     * @description User membuat laporan baru (bug/feedback).
     * @route POST /api/users/reports
     */
    createReport: asyncHandler(async (req, res) => {
      const userId = req.user.id;
      const { title, description } = req.body;

      const report = await userService.createReport(userId, { title, description });
      return sendSuccess(res, "Laporan berhasil dikirim, terima kasih atas masukan Anda.", report, 201);
    }),
  };
};
