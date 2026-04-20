import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import { formatAvatarUrl } from "../utils/urlHelper.js";
import GroupError from "../errors/GroupError.js";

/**
 * @description Helper internal untuk memvalidasi dan mengonversi ID Grup dari string (params) ke integer.
 * @param {string} idParam - ID yang didapat dari URL parameter.
 * @returns {number} ID Grup dalam bentuk Integer.
 * @throws {GroupError.BadRequest} Jika ID bukan angka valid.
 */
const validateAndParseGroupId = (idParam) => {
  const groupId = parseInt(idParam, 10);
  if (isNaN(groupId)) {
    throw GroupError.BadRequest("Format ID Grup tidak valid. Harap gunakan Angka.");
  }
  return groupId;
};

/**
 * Membuat instance GroupController dengan dependency injection.
 * @param {import('../services/groupService.js').GroupService} groupService - Instance logika bisnis grup.
 * @returns {object} Kumpulan method controller untuk manajemen grup.
 */
export const createGroupController = (groupService) => {
  return {
    /**
     * @description Membuat grup baru (User pembuat otomatis menjadi Admin).
     */
    createGroup: asyncHandler(async (req, res) => {
      const { name } = req.body;
      const adminId = req.user?.id;

      const newGroup = await groupService.createGroup(adminId, name);

      return sendSuccess(res, "Grup berhasil dibuat.", newGroup, 201);
    }),

    /**
     * @description Mengambil daftar semua grup di mana user terdaftar sebagai anggota.
     */
    getAllUserGroups: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const groups = await groupService.getAllUserGroups(userId);

      return sendSuccess(res, "Daftar grup berhasil diambil.", groups);
    }),

    /**
     * @description Mengambil detail spesifik sebuah grup (termasuk daftar anggota dan dokumen).
     */
    getGroupById: asyncHandler(async (req, res) => {
      const groupId = validateAndParseGroupId(req.params.groupId);
      const userId = req.user?.id;

      const group = await groupService.getGroupById(groupId, userId);

      // Normalisasi profilePictureUrl untuk seluruh anggota
      if (group.members) {
        group.members = group.members.map(member => {
          if (member.user) {
            member.user.profilePictureUrl = formatAvatarUrl(member.user.profilePictureUrl);
          }
          return member;
        });
      }

      // Normalisasi untuk admin
      if (group.admin) {
        group.admin.profilePictureUrl = formatAvatarUrl(group.admin.profilePictureUrl);
      }

      // Normalisasi untuk penanda tangan di masing-masing dokumen
      if (group.documents) {
        group.documents = group.documents.map(doc => {
          if (doc.signerRequests) {
            doc.signerRequests = doc.signerRequests.map(req => {
              if (req.user) {
                req.user.profilePictureUrl = formatAvatarUrl(req.user.profilePictureUrl);
              }
              return req;
            });
          }
          return doc;
        });
      }

      return sendSuccess(res, "Detail grup berhasil diambil.", group);
    }),

    /**
     * @description Mengubah nama grup yang sudah ada.
     */
    updateGroup: asyncHandler(async (req, res) => {
      const groupId = validateAndParseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const { name } = req.body;

      if (!name) {
        throw GroupError.BadRequest("Properti 'name' wajib diisi.");
      }

      const updatedGroup = await groupService.updateGroup(groupId, userId, name);

      return sendSuccess(res, "Nama grup berhasil diperbarui.", updatedGroup);
    }),

    /**
     * @description Menghapus grup secara permanen.
     */
    deleteGroup: asyncHandler(async (req, res) => {
      const groupId = validateAndParseGroupId(req.params.groupId);
      const userId = req.user?.id;

      await groupService.deleteGroup(groupId, userId);

      return sendSuccess(res, "Grup telah berhasil dihapus.");
    }),

    /**
     * @description Membuat tautan undangan (invitation link) untuk bergabung ke grup.
     */
    createInvitation: asyncHandler(async (req, res) => {
      const groupId = validateAndParseGroupId(req.params.groupId);
      const inviterId = req.user?.id;
      const { role } = req.body;

      if (!role) {
        throw GroupError.BadRequest("Properti 'role' wajib diisi.");
      }

      const invitation = await groupService.createInvitation(groupId, inviterId, role);
      const frontendUrl = (process.env.SITE_URL || "http://localhost:5173").replace(/\/$/, "");
      const invitationLink = `${frontendUrl}/join?token=${invitation.token}`;

      return sendSuccess(res, "Link undangan berhasil dibuat.", {
        ...invitation,
        invitationLink,
      }, 201);
    }),

    /**
     * @description Menerima undangan dan menambahkan user ke dalam grup.
     */
    acceptInvitation: asyncHandler(async (req, res) => {
      const { token } = req.body;
      const userId = req.user?.id;

      if (!token) throw GroupError.BadRequest("Token undangan wajib diisi.");

      const newMember = await groupService.acceptInvitation(token, userId);

      // Normalisasi foto profil member baru
      if (newMember?.user) {
        newMember.user.profilePictureUrl = formatAvatarUrl(newMember.user.profilePictureUrl);
      }

      return sendSuccess(res, "Berhasil bergabung dengan grup.", newMember, 201);
    }),

    /**
     * @description Mengeluarkan anggota dari grup (Kick Member).
     */
    removeMember: asyncHandler(async (req, res) => {
      const groupId = validateAndParseGroupId(req.params.groupId);
      const adminId = req.user?.id;
      const { userIdToRemove } = req.params;

      await groupService.removeMember(groupId, adminId, userIdToRemove);

      return sendSuccess(res, "Anggota berhasil dikeluarkan dari grup.");
    }),
  };
};
