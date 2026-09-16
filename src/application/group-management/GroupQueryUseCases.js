import crypto from "crypto";
import GroupError from "../../errors/GroupError.js";
import { cacheAside } from "../../lib/cache.js";
import {
  GROUP_DOCUMENTS_TTL_SECONDS,
  GROUP_MEMBERS_TTL_SECONDS,
  GROUP_SUMMARY_TTL_SECONDS,
  GROUPS_USER_LIST_TTL_SECONDS,
  groupDocumentsKey,
  groupMembersKey,
  groupSummaryKey,
  groupsUserListKey,
} from "./GroupCacheHelper.js";

const _hashGroupFilters = (filters) =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify(filters))
    .digest("hex")
    .slice(0, 8);

export class GroupQueryUseCases {
  /**
   * @param {import('./GroupUseCases.js').GroupUseCases} context 
   */
  constructor(context) {
    this.context = context;
  }

  /**
   * Mengambil ringkasan grup (metadata + counts) untuk view ringan.
   */
  async getGroupSummary(groupId, userId) {
    const member = await this.context.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    const summary = await cacheAside(
      groupSummaryKey(groupId),
      async () => {
        const group = await this.context.groupRepository.findSummaryById(groupId);
        if (!group) throw GroupError.NotFound(groupId);

        // Flatten _count → top-level untuk konsistensi dengan getAllUserGroups
        const { _count, ...rest } = group;
        return {
          ...rest,
          members_count: _count?.members || 0,
          docs_count: _count?.documents || 0,
        };
      },
      GROUP_SUMMARY_TTL_SECONDS,
    );

    return {
      ...summary,
      viewerRole: member.role,
    };
  }

  /**
   * Mengambil anggota grup dengan pagination.
   */
  async getGroupMembers(groupId, userId, { page = 1, limit = 20, search = null } = {}) {
    const member = await this.context.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    return cacheAside(
      groupMembersKey(groupId, page, limit, _hashGroupFilters({ search })),
      () => this.context.groupMemberRepository.findMembersByGroupId(groupId, { page, limit, search }),
      GROUP_MEMBERS_TTL_SECONDS,
    );
  }

  /**
   * Retrieves group details.
   */
  async getGroupById(groupId, userId, { includeSignatureImages = false } = {}) {
    const member = await this.context.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    const group = await this.context.groupRepository.findById(groupId, { includeSignatureImages });
    if (!group) throw GroupError.NotFound(groupId);
    return group;
  }

  /**
   * Retrieves all groups for a user.
   */
  async getAllUserGroups(userId) {
    return cacheAside(
      groupsUserListKey(userId),
      async () => {
        const memberships = await this.context.groupMemberRepository.findAllByUserId(userId, {
          include: { group: { include: { _count: { select: { members: true, documents: true } }, admin: { select: { userStatus: true } } } } },
        });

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
      },
      GROUPS_USER_LIST_TTL_SECONDS,
    );
  }

  /**
   * Mengambil dokumen grup dengan pagination.
   */
  async getGroupDocuments(groupId, userId, { page = 1, limit = 5, search = null, status = null, sortBy = 'newest', includeSignatureImages = false } = {}) {
    const member = await this.context.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    return cacheAside(
      groupDocumentsKey(groupId, page, limit, _hashGroupFilters({ search, status, sortBy, includeSignatureImages })),
      () => this.context.groupRepository.findDocumentsByGroupId(groupId, { page, limit, search, status, sortBy, includeSignatureImages }),
      GROUP_DOCUMENTS_TTL_SECONDS,
    );
  }
}
