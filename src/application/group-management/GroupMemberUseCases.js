import crypto from "node:crypto";
import GroupError from "../../errors/GroupError.js";
import CommonError from "../../errors/CommonError.js";
import { USER_QUOTAS } from "../../config/constants.js";
import { isSameId } from "../../utils/idUtils.js";
import logger from "../../utils/logger.js";
import { invalidateGroupCache, invalidateGroupsUserListCache } from "./GroupCacheHelper.js";

// Konstanta: 1 hari dalam milidetik
const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;

// Konstanta: status invitation & role
const GROUP_ROLE = Object.freeze({
  ADMIN: "admin_group",
});

const INVITATION_STATUS = Object.freeze({
  ACTIVE: "active",
});

export class GroupMemberUseCases {
  constructor(context) {
    this.context = context;
  }

  async createInvitation(groupId, inviterId, role) {
    const inviter = await this.context.groupMemberRepository.findByGroupAndUser(groupId, inviterId);
    if (inviter?.role !== GROUP_ROLE.ADMIN) {
      throw GroupError.UnauthorizedAccess("Hanya admin grup yang dapat membuat undangan.");
    }

    const maxMembers = USER_QUOTAS.MAX_MEMBERS_PER_GROUP;
    const currentCount = await this.context.groupMemberRepository.countByGroupId(groupId);
    if (currentCount >= maxMembers) {
      throw CommonError.Forbidden("Kapasitas anggota grup penuh.");
    }

    const token = crypto.randomBytes(20).toString("hex");
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    return this.context.groupInvitationRepository.create({
      groupId,
      inviterId,
      role,
      token,
      expiresAt,
      status: INVITATION_STATUS.ACTIVE,
    });
  }

  async acceptInvitation(token, userId) {
    const invitation = await this.context.groupInvitationRepository.findByToken(token);
    if (!invitation) throw GroupError.InvalidInvitation("Token tidak ditemukan.");

    const existing = await this.context.groupMemberRepository.findByGroupAndUser(invitation.groupId, userId);
    if (existing) throw GroupError.AlreadyMember();

    const currentCount = await this.context.groupMemberRepository.countByGroupId(invitation.groupId);
    if (currentCount >= USER_QUOTAS.MAX_MEMBERS_PER_GROUP) {
      throw CommonError.Forbidden("Grup sudah penuh.");
    }

    if (invitation.status !== INVITATION_STATUS.ACTIVE || invitation.expiresAt < new Date()) {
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

  async removeMember(groupId, adminId, userIdToRemove) {
    const admin = await this.context.groupMemberRepository.findByGroupAndUser(groupId, adminId);
    if (admin?.role !== GROUP_ROLE.ADMIN) {
      throw GroupError.UnauthorizedAccess("Hanya admin yang bisa mengeluarkan anggota.");
    }

    const target = await this.context.groupMemberRepository.findByGroupAndUser(groupId, userIdToRemove);
    if (!target) throw GroupError.NotFound("Anggota tidak ditemukan.");

    const group = await this.context.groupRepository.findById(groupId);
    if (!group) throw GroupError.NotFound("Grup tidak ditemukan.");

    // D-06: isSameId untuk perbandingan ID
    if (isSameId(group.adminId, userIdToRemove)) {
      throw GroupError.BadRequest("Tidak bisa mengeluarkan pemilik grup.");
    }

    await this.context.groupMemberRepository.deleteById(target.id);

    if (this.context.groupDocumentSignerRepository) {
      try {
        await this.context.groupDocumentSignerRepository.deletePendingSignersByGroupAndUser(groupId, userIdToRemove);
      } catch (err) {
        logger.warn(
          `[GroupMemberUseCases.removeMember] Gagal cleanup pending signers user ${userIdToRemove}: ${err.message}`
        );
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

export default GroupMemberUseCases;