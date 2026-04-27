import crypto from "crypto";
import GroupError from "../errors/GroupError.js";
import CommonError from "../errors/CommonError.js";
import { USER_QUOTAS } from "../config/constants.js";
import { getRedisClient } from "../config/redisClient.js";

// ✅ Redis Key Prefix untuk Group Invitation
const REDIS_INVITE_PREFIX = "group_invite:";

/**
 * Service class for handling business logic related to Groups, Members, and Invitations.
 */
export class GroupService {
  /**
   * @param {Object} groupRepository
   * @param {Object} groupMemberRepository
   * @param {Object} groupInvitationRepository
   * @param {Object} io - Socket.IO instance.
   * @param {Object} userService
   */
  constructor(groupRepository, groupMemberRepository, groupInvitationRepository, io, userService) {
    this.groupRepository = groupRepository;
    this.groupMemberRepository = groupMemberRepository;
    this.groupInvitationRepository = groupInvitationRepository;
    this.io = io;
    this.userService = userService;
  }

  async _isPremium(userId) {
    return await this.userService.isUserPremium(userId);
  }

  /**
   * Creates a new group.
   */
  async createGroup(adminId, name) {
    if (!name?.trim()) throw GroupError.BadRequest("Nama grup tidak boleh kosong.");

    // [FIX #3.1] Hapus query _isPremium yang tidak digunakan — limitGroup selalu pakai FREE quota
    const limitGroup = USER_QUOTAS.MAX_OWNED_GROUPS_FREE;
    const ownedGroupsCount = await this.groupRepository.countByAdminId(adminId);

    if (ownedGroupsCount >= limitGroup) {
      throw CommonError.Forbidden("Batas jumlah grup tercapai.");
    }

    return await this.groupRepository.createWithAdmin(adminId, name);
  }

  /**
   * Retrieves group details.
   */
  async getGroupById(groupId, userId) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    const group = await this.groupRepository.findById(groupId);
    if (!group) throw GroupError.NotFound(groupId);
    return group;
  }

  /**
   * Creates an invitation.
   */
  async createInvitation(groupId, inviterId, role) {
    const inviter = await this.groupMemberRepository.findByGroupAndUser(groupId, inviterId, false);
    if (!inviter || inviter.role !== "admin_group") {
      throw GroupError.UnauthorizedAccess("Hanya admin grup yang dapat membuat undangan.");
    }

    // [FIX #3.2] Hapus query _isPremium yang tidak digunakan
    const maxMembers = USER_QUOTAS.MAX_MEMBERS_PER_GROUP_FREE;
    const currentCount = await this.groupMemberRepository.countByGroupId(groupId);
    if (currentCount >= maxMembers) {
      throw CommonError.Forbidden("Kapasitas anggota grup penuh.");
    }

    const token = crypto.randomBytes(20).toString("hex");
    const expiresAt = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000);
    const ttlSeconds = Math.floor((expiresAt.getTime() - Date.now()) / 1000);

    const invitationData = {
      groupId,
      inviterId,
      role,
      token,
      expiresAt,
      status: "active",
    };

    // Simpan ke PostgreSQL (untuk histori admin)
    const result = await this.groupInvitationRepository.create(invitationData);

    // ✅ [REDIS] Cache token untuk lookup cepat saat user klik link undangan
    const redis = getRedisClient();
    if (redis) {
      await redis.setEx(
        `${REDIS_INVITE_PREFIX}${token}`,
        ttlSeconds,
        JSON.stringify({ id: result.id, groupId, inviterId, role, expiresAt: expiresAt.toISOString(), status: "active" })
      );
    }

    return result;
  }

  /**
   * Accepts an invitation.
   */
  async acceptInvitation(token, userId) {
    // ✅ [REDIS] Coba cari token di Redis terlebih dahulu (ultra-fast)
    let invitation = null;
    const redis = getRedisClient();
    if (redis) {
      const cached = await redis.get(`${REDIS_INVITE_PREFIX}${token}`);
      if (cached) {
        invitation = JSON.parse(cached);
        invitation.expiresAt = new Date(invitation.expiresAt);
      }
    }

    // Fallback ke PostgreSQL jika tidak ada di Redis
    if (!invitation) {
      invitation = await this.groupInvitationRepository.findByToken(token);
    }

    if (!invitation) throw GroupError.InvalidInvitation("Token tidak ditemukan.");

    const existing = await this.groupMemberRepository.findByGroupAndUser(invitation.groupId, userId, false);
    if (existing) throw GroupError.AlreadyMember();

    // [FIX #3.2] Hapus query _isPremium yang tidak digunakan
    const currentCount = await this.groupMemberRepository.countByGroupId(invitation.groupId);
    if (currentCount >= USER_QUOTAS.MAX_MEMBERS_PER_GROUP_FREE) {
      throw CommonError.Forbidden("Grup sudah penuh.");
    }

    if (invitation.status !== "active" || invitation.expiresAt < new Date()) {
      throw GroupError.InvalidInvitation("Undangan kedaluwarsa.");
    }

    const newMember = await this.groupMemberRepository.createFromInvitation(invitation, userId);

    // [FIX #3.4] Pakai newMember yang sudah ada, tidak perlu query ulang
    if (this.io) {
      this.io.to(`group_${invitation.groupId}`).emit("group_member_update", {
        action: "new_member",
        member: newMember,
        message: `Member baru bergabung!`,
      });
    }

    return newMember;
  }

  /**
   * Removes a member from the group.
   */
  async removeMember(groupId, adminId, userIdToRemove) {
    const admin = await this.groupMemberRepository.findByGroupAndUser(groupId, adminId, false);
    if (!admin || admin.role !== "admin_group") throw GroupError.UnauthorizedAccess("Hanya admin yang bisa mengeluarkan anggota.");

    const target = await this.groupMemberRepository.findByGroupAndUser(groupId, userIdToRemove, false);
    if (!target) throw GroupError.NotFound("Anggota tidak ditemukan.");

    // [FIX #3.6] Pakai findByIdSimple — hanya butuh adminId, tidak perlu full nested query
    const group = await this.groupRepository.findByIdSimple(groupId);
    if (group.adminId === userIdToRemove) throw GroupError.BadRequest("Tidak bisa mengeluarkan pemilik grup.");

    await this.groupMemberRepository.deleteById(target.id);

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
   * [FIX #3.6] Pakai findByIdSimple — hanya butuh adminId.
   */
  async deleteGroup(groupId, userId) {
    const group = await this.groupRepository.findByIdSimple(groupId);
    if (!group) throw GroupError.NotFound();
    if (group.adminId !== userId) throw GroupError.UnauthorizedAccess("Hanya pemilik utama yang bisa menghapus grup.");
    await this.groupRepository.deleteById(groupId);
  }

  /**
   * Retrieves all groups for a user.
   * [FIX #3.5] Gunakan filter().map() agar item null/undefined tidak masuk ke array hasil.
   */
  async getAllUserGroups(userId) {
    const memberships = await this.groupMemberRepository.findAllByUserId(userId, {
      include: { group: { include: { _count: { select: { members: true, documents: true } }, admin: { select: { userStatus: true } } } } },
    });

    // [FIX] filter(m => m.group) memastikan item null/falsy tidak masuk ke array
    return memberships
      .filter(m => m.group)
      .map(m => ({
        id: m.group.id,
        name: m.group.name,
        docs_count: m.group._count?.documents || 0,
        members_count: m.group._count?.members || 0,
        adminStatus: m.group.admin?.userStatus || "FREE",
        ownerId: m.group.adminId,
      }));
  }
}
