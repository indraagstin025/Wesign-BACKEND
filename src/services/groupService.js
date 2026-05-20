import crypto from "crypto";
import GroupError from "../errors/GroupError.js";
import CommonError from "../errors/CommonError.js";
import { USER_QUOTAS } from "../config/constants.js";

/**
 * Service class for handling business logic related to Groups, Members, and Invitations.
 */
export class GroupService {
  /**
   * @param {Object} groupRepository
   * @param {Object} groupMemberRepository
   * @param {Object} groupInvitationRepository
   * @param {Object} io - Socket.IO instance.
   * @param {Object} userService - Dipertahankan di signature untuk back-compat (tidak dipakai setelah Phase 0)
   */
  constructor(groupRepository, groupMemberRepository, groupInvitationRepository, io, userService, groupDocumentSignerRepository = null) {
    this.groupRepository = groupRepository;
    this.groupMemberRepository = groupMemberRepository;
    this.groupInvitationRepository = groupInvitationRepository;
    this.io = io;
    // [GQ-2] userService tidak lagi dipakai setelah Phase 0 (hapus _isPremium).
    // Dipertahankan di signature agar DI assembly di app.js tidak perlu diubah.
    this.groupDocumentSignerRepository = groupDocumentSignerRepository;
  }

  /**
   * Creates a new group.
   */
  async createGroup(adminId, name) {
    if (!name?.trim()) throw GroupError.BadRequest("Nama grup tidak boleh kosong.");

    const limitGroup = USER_QUOTAS.MAX_OWNED_GROUPS;
    const ownedGroupsCount = await this.groupRepository.countByAdminId(adminId);

    if (ownedGroupsCount >= limitGroup) {
      throw CommonError.Forbidden("Batas jumlah grup tercapai.");
    }

    return await this.groupRepository.createWithAdmin(adminId, name);
  }

  /**
   * Retrieves group details.
   *
   * [BE-5] Default tidak include signatureImage (base64). Caller yang butuh
   * (mis. signing page yang render preview) wajib pass `{ includeSignatureImages: true }`.
   */
  async getGroupById(groupId, userId, { includeSignatureImages = false } = {}) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    const group = await this.groupRepository.findById(groupId, { includeSignatureImages });
    if (!group) throw GroupError.NotFound(groupId);
    return group;
  }

  /**
   * [BE-4] Mengambil ringkasan grup (metadata + counts) untuk view ringan.
   *
   * Endpoint `/groups/:id/summary` pakai method ini → response ~5KB
   * vs ~50-200KB untuk `getGroupById`. Cocok untuk page header,
   * breadcrumb, sidebar, atau pre-load saat user klik sebelum buka full detail.
   *
   * @param {number} groupId
   * @param {string} userId
   * @returns {Promise<object>}
   */
  async getGroupSummary(groupId, userId) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    const group = await this.groupRepository.findSummaryById(groupId);
    if (!group) throw GroupError.NotFound(groupId);

    // Flatten _count → top-level untuk konsistensi dengan getAllUserGroups
    const { _count, ...rest } = group;
    return {
      ...rest,
      members_count: _count?.members || 0,
      docs_count: _count?.documents || 0,
      // viewerRole untuk UI (admin button visibility, dll)
      viewerRole: member.role,
    };
  }

  /**
   * [BE-4] Mengambil anggota grup dengan pagination.
   *
   * @param {number} groupId
   * @param {string} userId
   * @param {object} options - { page, limit, search }
   */
  async getGroupMembers(groupId, userId, { page = 1, limit = 20, search = null } = {}) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    return this.groupMemberRepository.findMembersByGroupId(groupId, { page, limit, search });
  }

  /**
   * Creates an invitation.
   */
  async createInvitation(groupId, inviterId, role) {
    const inviter = await this.groupMemberRepository.findByGroupAndUser(groupId, inviterId);
    if (!inviter || inviter.role !== "admin_group") {
      throw GroupError.UnauthorizedAccess("Hanya admin grup yang dapat membuat undangan.");
    }

    // [GB-2] Sebelumnya: `const group = await this.groupRepository.findById(groupId)` —
    // heavy query (include members, documents, dll) tapi hasilnya tidak dipakai
    // (sisa dari dead code `isOwnerPremium`). Dihapus.

    const maxMembers = USER_QUOTAS.MAX_MEMBERS_PER_GROUP;
    const currentCount = await this.groupMemberRepository.countByGroupId(groupId);
    if (currentCount >= maxMembers) {
      throw CommonError.Forbidden("Kapasitas anggota grup penuh.");
    }

    const token = crypto.randomBytes(20).toString("hex");
    const expiresAt = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000);

    return this.groupInvitationRepository.create({
      groupId,
      inviterId,
      role,
      token,
      expiresAt,
      status: "active",
    });
  }

  /**
   * Accepts an invitation.
   */
  async acceptInvitation(token, userId) {
    const invitation = await this.groupInvitationRepository.findByToken(token);
    if (!invitation) throw GroupError.InvalidInvitation("Token tidak ditemukan.");

    const existing = await this.groupMemberRepository.findByGroupAndUser(invitation.groupId, userId);
    if (existing) throw GroupError.AlreadyMember();

    // [GB-3] Sebelumnya: `const group = await this.groupRepository.findById(invitation.groupId)` —
    // heavy query hanya untuk mendapatkan `adminId` (yang sudah tidak dipakai setelah Phase 0).
    // `countByGroupId` sudah cukup untuk limit check.
    const currentCount = await this.groupMemberRepository.countByGroupId(invitation.groupId);
    if (currentCount >= USER_QUOTAS.MAX_MEMBERS_PER_GROUP) {
      throw CommonError.Forbidden("Grup sudah penuh.");
    }

    if (invitation.status !== "active" || invitation.expiresAt < new Date()) {
      throw GroupError.InvalidInvitation("Undangan kedaluwarsa.");
    }

    const newMember = await this.groupMemberRepository.createFromInvitation(invitation, userId);

    if (this.io) {
      const fullMemberData = await this.groupMemberRepository.findByGroupAndUser(invitation.groupId, userId);
      this.io.to(`group_${invitation.groupId}`).emit("group_member_update", {
        action: "new_member",
        member: fullMemberData || newMember,
        message: `${fullMemberData?.user?.name || "Member baru"} bergabung!`,
      });
    }

    return newMember;
  }

  /**
   * Removes a member from the group.
   */
  async removeMember(groupId, adminId, userIdToRemove) {
    const admin = await this.groupMemberRepository.findByGroupAndUser(groupId, adminId);
    if (!admin || admin.role !== "admin_group") throw GroupError.UnauthorizedAccess("Hanya admin yang bisa mengeluarkan anggota.");

    const target = await this.groupMemberRepository.findByGroupAndUser(groupId, userIdToRemove);
    if (!target) throw GroupError.NotFound("Anggota tidak ditemukan.");

    const group = await this.groupRepository.findById(groupId);
    if (group.adminId === userIdToRemove) throw GroupError.BadRequest("Tidak bisa mengeluarkan pemilik grup.");

    await this.groupMemberRepository.deleteById(target.id);

    if (this.groupDocumentSignerRepository) {
      try {
        await this.groupDocumentSignerRepository.deletePendingSignersByGroupAndUser(groupId, userIdToRemove);
      } catch (err) {
        console.warn(`[groupService.removeMember] Gagal cleanup pending signers user ${userIdToRemove}:`, err.message);
      }
    }

    if (this.io) {
      this.io.to(`group_${groupId}`).emit("group_member_update", {
        action: "kicked",
        userId: userIdToRemove,
        memberName: target.user?.name || "Anggota",
        message: `${target.user?.name || "Anggota"} dikeluarkan.`,
      });
    }
  }

  /**
   * Updates group information.
   */
  async updateGroup(groupId, userId, name) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member || member.role !== "admin_group") throw GroupError.UnauthorizedAccess("Hanya admin yang bisa mengubah ini.");

    const updatedGroup = await this.groupRepository.update(groupId, { name });

    if (this.io) {
      this.io.to(`group_${groupId}`).emit("group_info_update", {
        action: "update_info",
        group: updatedGroup,
        message: `Nama grup diubah menjadi "${name}".`,
      });
    }

    return updatedGroup;
  }

  /**
   * Deletes a group permanently.
   */
  async deleteGroup(groupId, userId) {
    const group = await this.groupRepository.findById(groupId);
    if (!group) throw GroupError.NotFound();
    if (group.adminId !== userId) throw GroupError.UnauthorizedAccess("Hanya pemilik utama yang bisa menghapus grup.");
    await this.groupRepository.deleteById(groupId);
  }

  /**
   * Retrieves all groups for a user.
   */
  async getAllUserGroups(userId) {
    const memberships = await this.groupMemberRepository.findAllByUserId(userId, {
      include: { group: { include: { _count: { select: { members: true, documents: true } }, admin: { select: { userStatus: true } } } } },
    });

    return memberships
      .map(m => m.group && ({
        id: m.group.id,
        name: m.group.name,
        docs_count: m.group._count?.documents || 0,
        members_count: m.group._count?.members || 0,
        adminStatus: m.group.admin?.userStatus || "FREE",
        ownerId: m.group.adminId,
      }))
  }

  /**
   * Mengambil dokumen grup dengan pagination.
   * @param {number} groupId
   * @param {string} userId - Untuk verifikasi membership
   * @param {object} options - { page, limit, search, status, sortBy, includeSignatureImages }
   *
   * [BE-5] `includeSignatureImages` default false — endpoint list dokumen
   * tidak perlu base64 signature image.
   */
  async getGroupDocuments(groupId, userId, { page = 1, limit = 5, search = null, status = null, sortBy = 'newest', includeSignatureImages = false } = {}) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    const result = await this.groupRepository.findDocumentsByGroupId(groupId, { page, limit, search, status, sortBy, includeSignatureImages });

    // Client-side sort untuk kriteria yang tidak bisa di-DB
    if (sortBy === 'status') {
      const STATUS_ORDER = { pending: 0, draft: 1, completed: 2, archived: 3 };
      result.data.sort((a, b) => {
        const aOrder = STATUS_ORDER[a.status?.toLowerCase()] ?? 99;
        const bOrder = STATUS_ORDER[b.status?.toLowerCase()] ?? 99;
        return aOrder - bOrder;
      });
    }

    return result;
  }
}
