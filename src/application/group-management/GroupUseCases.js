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

  // Helper method for socket events
  _emitToGroup(groupId, event, data) {
    if (!this.io || !groupId) return;
    try {
      this.io.to(`group_${groupId}`).emit(event, data);
    } catch (err) {
      logger.warn(`[groupService] emit gagal group=${groupId} event=${event}: ${err?.message || err}`);
    }
  }

  // --- Delegations for Query ---
  getGroupSummary(...args) { return this.queryUseCases.getGroupSummary(...args); }
  getGroupMembers(...args) { return this.queryUseCases.getGroupMembers(...args); }
  getGroupById(...args) { return this.queryUseCases.getGroupById(...args); }
  getAllUserGroups(...args) { return this.queryUseCases.getAllUserGroups(...args); }
  getGroupDocuments(...args) { return this.queryUseCases.getGroupDocuments(...args); }

  // --- Delegations for Admin ---
  createGroup(...args) { return this.adminUseCases.createGroup(...args); }
  updateGroup(...args) { return this.adminUseCases.updateGroup(...args); }
  deleteGroup(...args) { return this.adminUseCases.deleteGroup(...args); }

  // --- Delegations for Member ---
  createInvitation(...args) { return this.memberUseCases.createInvitation(...args); }
  acceptInvitation(...args) { return this.memberUseCases.acceptInvitation(...args); }
  removeMember(...args) { return this.memberUseCases.removeMember(...args); }
}
