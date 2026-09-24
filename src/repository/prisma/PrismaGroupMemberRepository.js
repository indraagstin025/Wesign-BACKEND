import GroupMemberRepository from "../interface/GroupMemberRepository.js";
import CommonError from "../../errors/CommonError.js";
import { GroupRole, InvitationStatus } from "../../config/documentConstants.js";

/**
 * @description Implementasi Repository untuk model 'GroupMember' menggunakan Prisma.
 */
export class PrismaGroupMemberRepository extends GroupMemberRepository {
  constructor(prisma) {
    super();
    if (!prisma) {
      throw CommonError.InternalServerError("Prisma client tidak ditemukan.");
    }
    this.prisma = prisma;
  }

  /**
   * @description Mencari banyak member sekaligus berdasarkan groupId dan list userIds.
   *
   * [H-5] Sebelumnya `_validateSignerMembership` di service loop
   * `findByGroupAndUser` per signer → N+1 round-trip ke DB. Method ini
   * batch query satu kali untuk semua userId, kemudian caller cek selisih
   * di memory.
   *
   * @param {number} groupId
   * @param {string[]} userIds
   * @returns {Promise<Array<{userId: string}>>}
   */
  async findManyByGroupAndUserIds(groupId, userIds) {
    if (!Array.isArray(userIds) || userIds.length === 0) return [];
    try {
      return await this.prisma.groupMember.findMany({
        where: {
          groupId,
          userId: { in: userIds },
        },
        select: { userId: true },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal cek member batch: ${err.message}`);
    }
  }

  /**
   * @description Mencari data keanggotaan spesifik berdasarkan groupId dan userId.
   * @param {number} groupId - ID grup (INT).
   * @param {string} userId - ID user (UUID String).
   * @returns {Promise<object|null>} Objek keanggotaan atau null.
   */
  async findByGroupAndUser(groupId, userId) {
    try {
      // [POST-MIGRASI] Pakai findUnique compound karena schema sudah punya
      // @@unique([groupId, userId], name: "unique_member_per_group").
      // [SB-3] Include group.name — caller (createGroupDocument, assignDocumentToGroup)
      // akses `member.group.name` untuk notifikasi.
      const result = await this.prisma.groupMember.findUnique({
        where: {
          unique_member_per_group: {
            groupId,
            userId,
          },
        },
        include: {
          group: { select: { id: true, name: true } },
        },
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari anggota grup: ${err.message}`);
    }
  }

  /**
   * @description Menemukan semua keanggotaan grup dari seorang user.
   * @param {string} userId - ID user (UUID String).
   * @param {object} options - Opsi Prisma (misal: { include: { group: true } }).
   * @returns {Promise<object[]>} Array keanggotaan.
   */
  async findAllByUserId(userId, options = {}) {
    try {
      const result = await this.prisma.groupMember.findMany({
        where: { userId },
        ...options,
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil daftar grup user: ${err.message}`);
    }
  }

  /**
   * @description Transaksi untuk menerima undangan:
   * 1. Membuat anggota baru.
   * 2. [UPDATE] Cek Logic Limit: Kurangi usageLimit jika ada. Set 'used' hanya jika limit habis.
   * @param {object} invitation - Objek undangan yang valid.
   * @param {string} userId - ID user yang menerima.
   * @returns {Promise<object>} Objek GroupMember yang baru.
   */
  async createFromInvitation(invitation, userId) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // [FIX #5] Re-read invitation di dalam transaksi untuk mencegah race condition.
        // Snapshot dari caller bisa stale ketika 2 user concurrent menerima undangan yang sama.
        const freshInvite = await tx.groupInvitation.findUnique({
          where: { id: invitation.id },
        });
        if (!freshInvite) {
          throw CommonError.BadRequest("Undangan tidak ditemukan.");
        }

        // 1. CEK STATUS & WAKTU
        if (freshInvite.status !== InvitationStatus.ACTIVE) {
          throw CommonError.BadRequest("Undangan sudah tidak aktif.");
        }
        if (freshInvite.expiresAt < new Date()) {
          throw CommonError.BadRequest("Undangan telah kedaluwarsa.");
        }

        // 2. CEK LIMIT (Hanya jika diset angka, jika null lewat saja)
        if (typeof freshInvite.usageLimit === "number" && freshInvite.usageLimit <= 0) {
          throw CommonError.BadRequest("Kuota undangan ini sudah habis.");
        }

        // [FIX #5b] Cek user sudah jadi member di dalam transaksi yang sama.
        const existingMember = await tx.groupMember.findFirst({
          where: { groupId: freshInvite.groupId, userId },
        });
        if (existingMember) {
          throw CommonError.BadRequest("Anda sudah menjadi anggota grup ini.");
        }

        // 3. Masukkan User ke Grup
        const newMember = await tx.groupMember.create({
          data: {
            groupId: freshInvite.groupId,
            userId: userId,
            role: freshInvite.role,
          },
        });

        // 4. LOGIKA UPDATE (Hanya jalan jika Anda suatu saat pakai limit angka)
        // Jika usageLimit NULL (Unlimited), blok ini TIDAK AKAN DIJALANKAN.
        if (typeof freshInvite.usageLimit === "number") {
          const updatedInvite = await tx.groupInvitation.update({
            where: { id: freshInvite.id },
            data: {
              usageLimit: { decrement: 1 },
            },
          });

          // [FIX #5c] Validasi defensif: bila negatif, berarti race condition lolos
          // (mis. limit=1 dan dua tx berjalan bersamaan). Lempar agar Prisma rollback.
          if (updatedInvite.usageLimit < 0) {
            throw CommonError.BadRequest("Kuota undangan habis bersamaan dengan user lain.");
          }

          if (updatedInvite.usageLimit <= 0) {
            await tx.groupInvitation.update({
              where: { id: freshInvite.id },
              data: { status: InvitationStatus.USED },
            });
          }
        }

        return newMember;
      });
    } catch (err) {
      if (err instanceof CommonError) throw err;
      throw CommonError.DatabaseError(`Gagal memproses penerimaan undangan: ${err.message}`);
    }
  }

  async countByGroupId(groupId) {
    try {
      const result = await this.prisma.groupMember.count({
        where: { groupId },
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghitung anggota grup: ${err.message}`);
    }
  }

  /**
   * [BE-4] Members listing dengan pagination + optional search.
   *
   * Sebelumnya frontend ambil semua members via `findById` (yang juga bawa
   * 100 documents + signerRequests). Endpoint `/groups/:id/members?page=X`
   * pakai method ini untuk fetch hanya members slice yang dipakai.
   *
   * @param {number} groupId
   * @param {object} [options]
   * @param {number} [options.page=1]
   * @param {number} [options.limit=20]
   * @param {string|null} [options.search] - Filter case-insensitive by user name/email.
   * @returns {Promise<{ data: object[], pagination: { page, limit, total, totalPages } }>}
   */
  async findMembersByGroupId(groupId, { page = 1, limit = 20, search = null } = {}) {
    try {
      const skip = (Math.max(1, page) - 1) * limit;
      const where = { groupId };
      if (search?.trim()) {
        const term = search.trim();
        where.user = {
          OR: [
            { name: { contains: term, mode: "insensitive" } },
            { email: { contains: term, mode: "insensitive" } },
          ],
        };
      }

      const [total, data] = await Promise.all([
        this.prisma.groupMember.count({ where }),
        this.prisma.groupMember.findMany({
          where,
          skip,
          take: Math.max(1, Math.min(limit, 100)),
          orderBy: [
            { role: "asc" }, // admin_group dulu (alphabetical)
            { createdAt: "asc" }, // [BE-4 fix] schema pakai createdAt, bukan joinedAt
          ],
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
                userStatus: true,
                profilePictureUrl: true,
              },
            },
          },
        }),
      ]);

      return {
        data,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      };
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil anggota grup: ${err.message}`);
    }
  }

  /**
   * @description Menghapus keanggotaan berdasarkan ID unik record GroupMember.
   * @param {number} memberId - ID unik dari tabel GroupMember (INT).
   * @returns {Promise<object>}
   */
  async deleteById(memberId) {
    try {
      await this.prisma.groupMember.delete({
        where: { id: memberId },
      });
      return { count: 1 };
    } catch (err) {
      // Idempotent delete: record tidak ditemukan → tetap dianggap sukses.
      if (err.code === "P2025") {
        return { count: 0 };
      }
      throw CommonError.DatabaseError(`Gagal menghapus anggota grup: ${err.message}`);
    }
  }

  /**
   * @description Menemukan SEMUA Admin dari sebuah grup.
   *
   * [M-6] Sebelumnya hanya `findAdminByGroupId` (return 1 admin). Schema
   *   memungkinkan multiple admin per grup, tapi notifikasi finalize hanya
   *   ke 1 admin pertama. Sekarang return list, caller bisa loop notify.
   *
   * @param {number} groupId
   * @returns {Promise<Array<{userId: string, group: {name: string}}>>}
   */
  async findAllAdminsByGroupId(groupId) {
    try {
      return await this.prisma.groupMember.findMany({
        where: {
          groupId,
          role: GroupRole.ADMIN,
        },
        select: {
          userId: true,
          group: {
            select: { name: true },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari semua Admin grup: ${err.message}`);
    }
  }

  /**
   * @description Menemukan Admin dari sebuah grup.
   * @param {number} groupId
   * @returns {Promise<object|null>} Data admin (userId) dan nama grup.
   */
  async findAdminByGroupId(groupId) {
    try {
      return await this.prisma.groupMember.findFirst({
        where: {
          groupId,
          role: GroupRole.ADMIN,
        },
        select: {
          userId: true,
          group: {
            select: { name: true },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari Admin grup: ${err.message}`);
    }
  }
}

export default PrismaGroupMemberRepository;