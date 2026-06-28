import GroupError from "../../errors/GroupError.js";
import CommonError from "../../errors/CommonError.js";
import { USER_QUOTAS } from "../../config/constants.js";
import { invalidateGroupCache, invalidateGroupsUserListCache } from "./GroupCacheHelper.js";

export class GroupAdminUseCases {
  /**
   * @param {import('./GroupUseCases.js').GroupUseCases} context 
   */
  constructor(context) {
    this.context = context;
  }

  /**
   * Creates a new group.
   */
  async createGroup(adminId, name) {
    if (!name?.trim()) throw GroupError.BadRequest("Nama grup tidak boleh kosong.");

    const limitGroup = USER_QUOTAS.MAX_OWNED_GROUPS;
    const ownedGroupsCount = await this.context.groupRepository.countByAdminId(adminId);

    if (ownedGroupsCount >= limitGroup) {
      throw CommonError.Forbidden("Batas jumlah grup tercapai.");
    }

    const group = await this.context.groupRepository.createWithAdmin(adminId, name);

    await invalidateGroupsUserListCache();

    return group;
  }

  /**
   * Updates group information.
   */
  async updateGroup(groupId, userId, name) {
    const member = await this.context.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member || member.role !== "admin_group") throw GroupError.UnauthorizedAccess("Hanya admin yang bisa mengubah ini.");

    const updatedGroup = await this.context.groupRepository.update(groupId, { name });

    this.context._emitToGroup(groupId, "group_info_update", {
      action: "update_info",
      group: updatedGroup,
      message: `Nama grup diubah menjadi "${name}".`,
    });

    await Promise.all([
      invalidateGroupCache(groupId),
      invalidateGroupsUserListCache(),
    ]);

    return updatedGroup;
  }

  /**
   * Deletes a group permanently.
   */
  async deleteGroup(groupId, userId) {
    const group = await this.context.groupRepository.findById(groupId);
    if (!group) throw GroupError.NotFound();
    if (group.adminId !== userId) throw GroupError.UnauthorizedAccess("Hanya pemilik utama yang bisa menghapus grup.");
    
    await this.context.groupRepository.deleteById(groupId);

    await Promise.all([
      invalidateGroupCache(groupId),
      invalidateGroupsUserListCache(),
    ]);
  }
}
