import crypto from "crypto";
import GroupError from "../errors/GroupError.js";
import CommonError from "../errors/CommonError.js";
import { USER_QUOTAS } from "../config/constants.js";
import { cacheAside, invalidate, invalidatePattern } from "../lib/cache.js";

/**
 * [Redis P3-1] Group cache.
 *
 * Group data adalah read-heavy + cross-user shared:
 * - Summary endpoint dipanggil di banyak halaman (sidebar, breadcrumb, header)
 * - Members list dipanggil di setiap GroupDetail page
 * - 5 user dari same group navigate bersamaan = 5× query identik tanpa cache
 *
 * Cache strategi:
 * - `group:{groupId}:summary` TTL 3 menit — metadata + counts (rare change)
 * - `group:{groupId}:members:p{page}:l{limit}:f{filterHash}` TTL 60 detik —
 *   pagination + search filter
 *
 * Mutation invalidate seluruh `group:{groupId}:*` via SCAN pattern.
 *
 * Untuk getAllUserGroups, key per-user `groups:user:{userId}:list` TTL 60 detik.
 */
const GROUP_SUMMARY_TTL_SECONDS = 3 * 60;
const GROUP_MEMBERS_TTL_SECONDS = 60;
const GROUPS_USER_LIST_TTL_SECONDS = 60;

const _hashGroupFilters = (filters) =>
  crypto
    .createHash("md5")
    .update(JSON.stringify(filters))
    .digest("hex")
    .slice(0, 8);

const _groupSummaryKey = (groupId) => `group:${groupId}:summary`;
const _groupMembersKey = (groupId, page, limit, filters) =>
  `group:${groupId}:members:p${page}:l${limit}:f${_hashGroupFilters(filters)}`;
const _groupAllKeysPattern = (groupId) => `group:${groupId}:*`;
const _groupsUserListKey = (userId) => `groups:user:${userId}:list`;
const _groupsUserListPattern = () => `groups:user:*:list`;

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

    const group = await this.groupRepository.createWithAdmin(adminId, name);

    // [Redis P3-1] User group list stale (grup baru muncul untuk admin).
    await this._invalidateGroupsListCache();

    return group;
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
   * [Redis P3-1] Cache 3 menit di key `group:{groupId}:summary` — group
   *   metadata jarang berubah; cross-user shared (5 user same group fetch
   *   bersamaan = 1 DB query, 4 cache hit).
   *
   * @param {number} groupId
   * @param {string} userId
   * @returns {Promise<object>}
   */
  async getGroupSummary(groupId, userId) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    const summary = await cacheAside(
      _groupSummaryKey(groupId),
      async () => {
        const group = await this.groupRepository.findSummaryById(groupId);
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

    // viewerRole tidak di-cache — per-user, tergantung membership context
    return {
      ...summary,
      viewerRole: member.role,
    };
  }

  /**
   * [BE-4] Mengambil anggota grup dengan pagination.
   *
   * [Redis P3-1] Cache per-page TTL 60 detik. Mutation member (invitation
   *   accept, kick) invalidate seluruh `group:{groupId}:*`.
   *
   * @param {number} groupId
   * @param {string} userId
   * @param {object} options - { page, limit, search }
   */
  async getGroupMembers(groupId, userId, { page = 1, limit = 20, search = null } = {}) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw GroupError.UnauthorizedAccess("Anda bukan anggota grup ini.");

    return cacheAside(
      _groupMembersKey(groupId, page, limit, { search }),
      () => this.groupMemberRepository.findMembersByGroupId(groupId, { page, limit, search }),
      GROUP_MEMBERS_TTL_SECONDS,
    );
  }

  /**
   * @private
   * [Redis P3-1] Invalidate semua cache untuk grup tertentu.
   *   Dipanggil saat ada perubahan member/metadata grup.
   */
  async _invalidateGroupCache(groupId) {
    if (!groupId) return;
    await invalidatePattern(_groupAllKeysPattern(groupId));
  }

  /**
   * @private
   * [Redis P3-1] Invalidate cache list grup user. Saat member ditambah/keluar,
   *   list grup yang user lihat juga berubah (member count bertambah/berkurang
   *   di entry mereka). Pakai broad pattern `groups:user:*:list` karena kita
   *   tidak tahu siapa saja member yang affected (selain insert/remove user).
   */
  async _invalidateGroupsListCache() {
    await invalidatePattern(_groupsUserListPattern());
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
      this._emitToGroup(invitation.groupId, "group_member_update", {
        action: "new_member",
        member: fullMemberData || newMember,
        message: `${fullMemberData?.user?.name || "Member baru"} bergabung!`,
      });
    }

    // [Redis P3-1] Member baru → group cache + user list stale (member count change).
    await Promise.all([
      this._invalidateGroupCache(invitation.groupId),
      this._invalidateGroupsListCache(),
    ]);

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

    this._emitToGroup(groupId, "group_member_update", {
      action: "kicked",
      userId: userIdToRemove,
      memberName: target.user?.name || "Anggota",
      message: `${target.user?.name || "Anggota"} dikeluarkan.`,
    });

    // [Redis P3-1] Member kick → group cache + user list stale.
    await Promise.all([
      this._invalidateGroupCache(groupId),
      this._invalidateGroupsListCache(),
    ]);
  }

  /**
   * Updates group information.
   */
  async updateGroup(groupId, userId, name) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member || member.role !== "admin_group") throw GroupError.UnauthorizedAccess("Hanya admin yang bisa mengubah ini.");

    const updatedGroup = await this.groupRepository.update(groupId, { name });

    this._emitToGroup(groupId, "group_info_update", {
      action: "update_info",
      group: updatedGroup,
      message: `Nama grup diubah menjadi "${name}".`,
    });

    // [Redis P3-1] Nama berubah → summary stale + user list (nama group ada di list).
    await Promise.all([
      this._invalidateGroupCache(groupId),
      this._invalidateGroupsListCache(),
    ]);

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

    // [Redis P3-1] Group hilang → semua cache untuk grup + list stale.
    await Promise.all([
      this._invalidateGroupCache(groupId),
      this._invalidateGroupsListCache(),
    ]);
  }

  /**
   * Retrieves all groups for a user.
   *
   * [Redis P3-1] Cache `groups:user:{userId}:list` TTL 60 detik. Mutation
   *   yang affect membership (createGroup, deleteGroup, acceptInvitation,
   *   removeMember) invalidate broad `groups:user:*:list`.
   */
  async getAllUserGroups(userId) {
    return cacheAside(
      _groupsUserListKey(userId),
      async () => {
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
          }));
      },
      GROUPS_USER_LIST_TTL_SECONDS,
    );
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
      const STATUS_ORDER = { pending: 0, finalizing: 1, draft: 2, completed: 3, archived: 4 };
      result.data.sort((a, b) => {
        const aOrder = STATUS_ORDER[a.status?.toLowerCase()] ?? 99;
        const bOrder = STATUS_ORDER[b.status?.toLowerCase()] ?? 99;
        return aOrder - bOrder;
      });
    }

    return result;
  }

  _emitToGroup(groupId, event, data) {
    if (!this.io || !groupId) return;
    try {
      this.io.to(`group_${groupId}`).emit(event, data);
    } catch (err) {
      console.warn(`[groupService] emit gagal group=${groupId} event=${event}: ${err?.message || err}`);
    }
  }
}
