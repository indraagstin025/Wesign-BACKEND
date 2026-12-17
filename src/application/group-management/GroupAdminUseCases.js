import GroupError from "../../errors/GroupError.js";
import CommonError from "../../errors/CommonError.js";
import { USER_QUOTAS } from "../../config/constants.js";
import { isSameId } from "../../utils/idUtils.js";
import { invalidateGroupCache, invalidateGroupsUserListCache } from "./GroupCacheHelper.js";
import { invalidateUserQuotaCache } from "../users/UserCacheHelper.js";

const GROUP_ROLE = Object.freeze({
  ADMIN: "admin_group",
});

export class GroupAdminUseCases {
  constructor(context) {
    this.context = context;
  }

  async createGroup(adminId, name) {
    if (!name?.trim()) throw GroupError.BadRequest("Nama grup tidak boleh kosong.");

    const limitGroup = USER_QUOTAS.MAX_OWNED_GROUPS;
    const ownedGroupsCount = await this.context.groupRepository.countByAdminId(adminId);

    if (ownedGroupsCount >= limitGroup) {
      throw CommonError.Forbidden("Batas jumlah grup tercapai.");
    }

    const group = await this.context.groupRepository.createWithAdmin(adminId, name);

    await Promise.all([
      invalidateGroupsUserListCache(),
      invalidateUserQuotaCache(adminId),
    ]);

    return group;
  }

  async updateGroup(groupId, userId, name) {
    const member = await this.context.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (member?.role !== GROUP_ROLE.ADMIN) {
      throw GroupError.UnauthorizedAccess("Hanya admin yang bisa mengubah ini.");
    }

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

  async deleteGroup(groupId, userId) {
    const group = await this.context.groupRepository.findById(groupId);
    if (!group) throw GroupError.NotFound();

    // D-06: isSameId untuk perbandingan ID
    if (!isSameId(group.adminId, userId)) {
      throw GroupError.UnauthorizedAccess("Hanya pemilik utama yang bisa menghapus grup.");
    }

    await this.context.groupRepository.deleteById(groupId);

    await Promise.all([
      invalidateGroupCache(groupId),
      invalidateGroupsUserListCache(),
      invalidateUserQuotaCache(group.ownerId ?? group.adminId),
    ]);
  }
}

export default GroupAdminUseCases;