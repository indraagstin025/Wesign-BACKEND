import crypto from "crypto";
import GroupError from "../../errors/GroupError.js";
import CommonError from "../../errors/CommonError.js";
import { USER_QUOTAS } from "../../config/constants.js";
import logger from "../../utils/logger.js";
import { invalidateGroupCache, invalidateGroupsUserListCache } from "./GroupCacheHelper.js";

export class GroupMemberUseCases {
  /**
   * @param {import('./GroupUseCases.js').GroupUseCases} context 
   */
  constructor(context) {
    this.context = context;
  }

  /**
   * Creates an invitation.
   */
  async createInvitation(groupId, inviterId, role) {
    const inviter = await this.context.groupMemberRepository.findByGroupAndUser(groupId, inviterId);
    if (!inviter || inviter.role !== "admin_group") {
      throw GroupError.UnauthorizedAccess("Hanya admin grup yang dapat membuat undangan.");
    }

    const maxMembers = USER_QUOTAS.MAX_MEMBERS_PER_GROUP;
    const currentCount = await this.context.groupMemberRepository.countByGroupId(groupId);
    if (currentCount >= maxMembers) {
      throw CommonError.Forbidden("Kapasitas anggota grup penuh.");
    }

    const token = crypto.randomBytes(20).toString("hex");
    const expiresAt = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000);

    return this.context.groupInvitationRepository.create({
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
    const invitation = await this.context.groupInvitationRepository.findByToken(token);
    if (!invitation) throw GroupError.InvalidInvitation("Token tidak ditemukan.");

    const existing = await this.context.groupMemberRepository.findByGroupAndUser(invitation.groupId, userId);
    if (existing) throw GroupError.AlreadyMember();

    const currentCount = await this.context.groupMemberRepository.countByGroupId(invitation.groupId);
    if (currentCount >= USER_QUOTAS.MAX_MEMBERS_PER_GROUP) {
      throw CommonError.Forbidden("Grup sudah penuh.");
    }

    if (invitation.status !== "active" || invitation.expiresAt < new Date()) {
      throw GroupError.InvalidInvitation("Undangan kedaluwarsa.");
    }

    const newMember = await this.context.groupMemberRepository.createFromInvitation(invitation, userId);

    if (this.context.io) {
      const fullMemberData = await this.context.groupMemberRepository.findByGroupAndUser(invitation.groupId, userId);
      this.context._emitToGroup(invitation.groupId, "group_member_update", {
        action: "new_member",
        member: fullMemberData || newMember,
        message: `${fullMemberData?.user?.name || "Member baru"} bergabung!`,
      });
    }

    await Promise.all([
      invalidateGroupCache(invitation.groupId),
      invalidateGroupsUserListCache(),
    ]);

    return newMember;
  }

  /**
   * Removes a member from the group.
   */
  async removeMember(groupId, adminId, userIdToRemove) {
    const admin = await this.context.groupMemberRepository.findByGroupAndUser(groupId, adminId);
    if (!admin || admin.role !== "admin_group") throw GroupError.UnauthorizedAccess("Hanya admin yang bisa mengeluarkan anggota.");

    const target = await this.context.groupMemberRepository.findByGroupAndUser(groupId, userIdToRemove);
    if (!target) throw GroupError.NotFound("Anggota tidak ditemukan.");

    const group = await this.context.groupRepository.findById(groupId);
    if (group.adminId === userIdToRemove) throw GroupError.BadRequest("Tidak bisa mengeluarkan pemilik grup.");

    await this.context.groupMemberRepository.deleteById(target.id);

    if (this.context.groupDocumentSignerRepository) {
      try {
        await this.context.groupDocumentSignerRepository.deletePendingSignersByGroupAndUser(groupId, userIdToRemove);
      } catch (err) {
        logger.warn(`[groupService.removeMember] Gagal cleanup pending signers user ${userIdToRemove}: ${err.message}`);
      }
    }

    this.context._emitToGroup(groupId, "group_member_update", {
      action: "kicked",
      userId: userIdToRemove,
      memberName: target.user?.name || "Anggota",
      message: `${target.user?.name || "Anggota"} dikeluarkan.`,
    });

    await Promise.all([
      invalidateGroupCache(groupId),
      invalidateGroupsUserListCache(),
    ]);
  }
}
