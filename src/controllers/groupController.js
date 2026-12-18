import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import { formatAvatarUrl } from "../utils/urlHelper.js";
import { parseGroupId, parsePagination } from "../utils/validationUtils.js";
import GroupError from "../errors/GroupError.js";
import { DocumentStatus } from "../config/documentConstants.js";

// [FIX #28] Whitelist role yang diperbolehkan untuk invitation.
const ALLOWED_INVITATION_ROLES = ["member", "admin_group", "viewer"];
const MAX_GROUP_NAME_LENGTH = 100;
const GROUP_MEMBERS_DEFAULT_LIMIT = 20;
const GROUP_DOCUMENTS_DEFAULT_LIMIT = 5;
const ALLOWED_GROUP_DOCUMENT_SORT_BY = ["newest", "oldest", "az", "za", "status", "signers"];
const ALLOWED_GROUP_DOCUMENT_STATUSES = Object.values(DocumentStatus);

const normalizeUserAvatar = (user) => {
  if (user) {
    user.profilePictureUrl = formatAvatarUrl(user.profilePictureUrl);
  }
};

const normalizeMemberAvatars = (members = []) => {
  for (const member of members) {
    normalizeUserAvatar(member.user);
  }
};

const normalizeSignerRequestAvatars = (documents = []) => {
  for (const doc of documents) {
    for (const sr of doc.signerRequests || []) {
      normalizeUserAvatar(sr.user);
    }
  }
};

/**
 * [BE-18] Single-pass avatar normalization untuk response getGroupById.
 *
 * Mutate object in-place untuk efisiensi (tidak alokasi map() baru per level).
 * Triple-loop members + admin + documents.signerRequests ditangani di helper
 * tunggal supaya pattern konsisten dan mudah unit test.
 */
function normalizeGroupAvatars(group) {
  if (!group) return;
  normalizeUserAvatar(group.admin);
  normalizeMemberAvatars(group.members);
  normalizeSignerRequestAvatars(group.documents);
}

const parseGroupPagination = (query, defaultLimit) => {
  const source = query || {};
  const hasLimit = source.limit !== undefined && source.limit !== null && source.limit !== "";
  return parsePagination({
    ...source,
    limit: hasLimit ? source.limit : defaultLimit,
  });
};

const normalizeOptionalSearch = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
};

const parseGroupDocumentStatusFilter = (value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  const status = value.trim().toLowerCase();
  if (!ALLOWED_GROUP_DOCUMENT_STATUSES.includes(status)) {
    throw GroupError.BadRequest(
      `Status dokumen tidak valid. Harus salah satu dari: ${ALLOWED_GROUP_DOCUMENT_STATUSES.join(", ")}.`
    );
  }
  return status;
};

const parseGroupDocumentSortBy = (value) => {
  if (typeof value !== "string" || !value.trim()) return "newest";
  const sortBy = value.trim().toLowerCase();
  if (!ALLOWED_GROUP_DOCUMENT_SORT_BY.includes(sortBy)) {
    throw GroupError.BadRequest(
      `Sort dokumen tidak valid. Harus salah satu dari: ${ALLOWED_GROUP_DOCUMENT_SORT_BY.join(", ")}.`
    );
  }
  return sortBy;
};

/**
 * Membuat instance GroupController dengan dependency injection.
 * @param {import('../application/group-management/GroupUseCases.js').GroupUseCases} groupService - Instance logika bisnis grup.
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

      // [FIX #28] Validasi panjang nama grup di controller.
      const trimmedName = typeof name === "string" ? name.trim() : "";
      if (!trimmedName) {
        throw GroupError.BadRequest("Nama grup tidak boleh kosong.");
      }
      if (trimmedName.length > MAX_GROUP_NAME_LENGTH) {
        throw GroupError.BadRequest(`Nama grup maksimal ${MAX_GROUP_NAME_LENGTH} karakter.`);
      }

      const newGroup = await groupService.createGroup(adminId, trimmedName);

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
     *
     * [BE-5] Default tidak include base64 signature image. Caller yang butuh
     * (mis. signing page) pass `?includeSignatureImages=true` di query.
     *
     * [BE-18] Avatar normalization sebelumnya 3 nested map (members × admin
     * × documents.signerRequests) dengan branching kondisi → N×M complexity.
     * Untuk grup 50 member × 100 doc × 5 signer = 25K calls formatAvatarUrl.
     * Sekarang single-pass via helper rekursif yang traverse sekali +
     * conditional check.
     */
    getGroupById: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const includeSignatureImages = req.query.includeSignatureImages === "true";

      const group = await groupService.getGroupById(groupId, userId, { includeSignatureImages });

      // [BE-18] Single-pass normalization
      normalizeGroupAvatars(group);

      return sendSuccess(res, "Detail grup berhasil diambil.", group);
    }),

    /**
     * @description [BE-4] Ringkasan grup ringan (metadata + counts).
     *   Cocok untuk header, breadcrumb, atau pre-fetch sebelum buka detail penuh.
     *   Response ~5KB vs ~50-200KB untuk getGroupById.
     * @route GET /api/groups/:groupId/summary
     */
    getGroupSummary: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;

      const summary = await groupService.getGroupSummary(groupId, userId);

      // Normalisasi single avatar admin
      if (summary.admin) {
        summary.admin.profilePictureUrl = formatAvatarUrl(summary.admin.profilePictureUrl);
      }

      return sendSuccess(res, "Ringkasan grup berhasil diambil.", summary);
    }),

    /**
     * @description [BE-4] List anggota grup dengan pagination.
     *   Sebelumnya members hanya tersedia via getGroupById (full payload).
     *   Endpoint ini cocok untuk member tab / dialog yang butuh paginated list.
     * @route GET /api/groups/:groupId/members?page=1&limit=20&search=
     */
    getGroupMembers: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const { page, limit } = parseGroupPagination(req.query, GROUP_MEMBERS_DEFAULT_LIMIT);
      const search = normalizeOptionalSearch(req.query.search);

      const result = await groupService.getGroupMembers(groupId, userId, { page, limit, search });

      // Normalisasi avatar di list members
      if (result.data) {
        for (const member of result.data) {
          if (member.user) {
            member.user.profilePictureUrl = formatAvatarUrl(member.user.profilePictureUrl);
          }
        }
      }

      return sendSuccess(res, "Anggota grup berhasil diambil.", result);
    }),

    /**
     * @description Mengubah nama grup yang sudah ada.
     */
    updateGroup: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const { name } = req.body;

      const trimmedName = typeof name === "string" ? name.trim() : "";
      if (!trimmedName) {
        throw GroupError.BadRequest("Properti 'name' wajib diisi.");
      }
      if (trimmedName.length > MAX_GROUP_NAME_LENGTH) {
        throw GroupError.BadRequest(`Nama grup maksimal ${MAX_GROUP_NAME_LENGTH} karakter.`);
      }

      const updatedGroup = await groupService.updateGroup(groupId, userId, trimmedName);

      return sendSuccess(res, "Nama grup berhasil diperbarui.", updatedGroup);
    }),

    /**
     * @description Menghapus grup secara permanen.
     */
    deleteGroup: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;

      await groupService.deleteGroup(groupId, userId);

      return sendSuccess(res, "Grup telah berhasil dihapus.");
    }),

    /**
     * @description Membuat tautan undangan (invitation link) untuk bergabung ke grup.
     */
    createInvitation: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const inviterId = req.user?.id;
      const { role } = req.body;

      // [FIX #28] Whitelist role.
      if (!role || !ALLOWED_INVITATION_ROLES.includes(role)) {
        throw GroupError.BadRequest(
          `Properti 'role' wajib diisi dan harus salah satu dari: ${ALLOWED_INVITATION_ROLES.join(", ")}.`
        );
      }

      const invitation = await groupService.createInvitation(groupId, inviterId, role);
      const frontendUrl = (process.env.SITE_URL || "http://localhost:5173").replace(/\/$/, "");
      const invitationLink = `${frontendUrl}/groups/join?token=${invitation.token}`;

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

      // [FIX #26] Normalisasi avatar dihapus karena `createFromInvitation` tidak meng-include
      // relasi `user` (selalu undefined). Bila kelak service mulai include user,
      // tambahkan kembali normalisasi di sini.

      return sendSuccess(res, "Berhasil bergabung dengan grup.", newMember, 201);
    }),

    /**
     * @description Mengeluarkan anggota dari grup (Kick Member).
     */
    removeMember: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const adminId = req.user?.id;
      const { userIdToRemove } = req.params;

      // [FIX #28] Validasi minimal: userIdToRemove harus string non-empty.
      if (typeof userIdToRemove !== "string" || !userIdToRemove.trim()) {
        throw GroupError.BadRequest("User ID yang akan dikeluarkan wajib diisi.");
      }

      await groupService.removeMember(groupId, adminId, userIdToRemove);

      return sendSuccess(res, "Anggota berhasil dikeluarkan dari grup.");
    }),

    /**
     * @description Mengambil dokumen grup dengan server-side pagination.
     * @route GET /api/groups/:groupId/documents?page=1&limit=10&search=&status=
     *
     * [BE-5] Default tidak include base64 signature image (`?includeSignatureImages=true` untuk include).
     */
    getGroupDocuments: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const { page, limit } = parseGroupPagination(req.query, GROUP_DOCUMENTS_DEFAULT_LIMIT);
      const search = normalizeOptionalSearch(req.query.search);
      const status = parseGroupDocumentStatusFilter(req.query.status);
      const sortBy = parseGroupDocumentSortBy(req.query.sortBy);
      const includeSignatureImages = req.query.includeSignatureImages === "true";

      const result = await groupService.getGroupDocuments(groupId, userId, { page, limit, search, status, sortBy, includeSignatureImages });

      // [BE-18] Normalisasi profilePictureUrl untuk signer di setiap dokumen.
      // Single-pass via helper — tidak alokasi map() baru per level.
      if (result.data) {
        for (const doc of result.data) {
          if (doc.signerRequests) {
            for (const sr of doc.signerRequests) {
              if (sr.user) {
                sr.user.profilePictureUrl = formatAvatarUrl(sr.user.profilePictureUrl);
              }
            }
          }
        }
      }

      return sendSuccess(res, "Dokumen grup berhasil diambil.", result);
    }),
  };
};
