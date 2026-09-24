import CommonError from "../../errors/CommonError.js";
import logger from "../../utils/logger.js";
import { GroupQueryUseCases } from "./GroupQueryUseCases.js";
import { GroupAdminUseCases } from "./GroupAdminUseCases.js";
import { GroupMemberUseCases } from "./GroupMemberUseCases.js";

export class GroupUseCases {
  constructor(groupRepository, groupMemberRepository, groupInvitationRepository, io, userService, groupDocumentSignerRepository = null) {
    if (!groupRepository || !groupMemberRepository || !groupInvitationRepository) {
      throw CommonError.InternalServerError("Dependensi untuk GroupService tidak lengkap.");
    }

    this.groupRepository = groupRepository;
    this.groupMemberRepository = groupMemberRepository;
    this.groupInvitationRepository = groupInvitationRepository;
    this.io = io;
    this.userService = userService; // For backwards compatibility
    this.groupDocumentSignerRepository = groupDocumentSignerRepository;

    this.queryUseCases = new GroupQueryUseCases(this);
    this.adminUseCases = new GroupAdminUseCases(this);
    this.memberUseCases = new GroupMemberUseCases(this);
  }

  // ─── Helper ─────────────────────────────────────────────────────────────
  _emitToGroup(groupId, event, data) {
    if (!this.io || !groupId) return;
    try {
      this.io.to(`group_${groupId}`).emit(event, data);
    } catch (err) {
      logger.warn(`[GroupUseCases] emit gagal group=${groupId} event=${event}: ${err?.message || err}`);
    }
  }

  // ─── Facade — D-17: signature eksplisit, tanpa `...args` ────────────────

  // Query
  getGroupSummary(groupId, userId) {
    return this.queryUseCases.getGroupSummary(groupId, userId);
  }

  getGroupMembers(groupId, userId, options = {}) {
    return this.queryUseCases.getGroupMembers(groupId, userId, options);
  }

  getGroupById(groupId, userId, options = {}) {
    return this.queryUseCases.getGroupById(groupId, userId, options);
  }

  getAllUserGroups(userId) {
    return this.queryUseCases.getAllUserGroups(userId);
  }

  getGroupDocuments(groupId, userId, options = {}) {
    return this.queryUseCases.getGroupDocuments(groupId, userId, options);
  }

  // Admin
  createGroup(adminId, name) {
    return this.adminUseCases.createGroup(adminId, name);
  }

  updateGroup(groupId, userId, name) {
    return this.adminUseCases.updateGroup(groupId, userId, name);
  }

  deleteGroup(groupId, userId) {
    return this.adminUseCases.deleteGroup(groupId, userId);
  }

  // Member
  createInvitation(groupId, inviterId, role) {
    return this.memberUseCases.createInvitation(groupId, inviterId, role);
  }

  acceptInvitation(token, userId) {
    return this.memberUseCases.acceptInvitation(token, userId);
  }

  removeMember(groupId, adminId, userIdToRemove) {
    return this.memberUseCases.removeMember(groupId, adminId, userIdToRemove);
  }
}

export default GroupUseCases;