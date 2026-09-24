import GroupRepository from "../interface/GroupRepository.js";
import CommonError from "../../errors/CommonError.js";
import { GroupRole, DocumentStatus } from "../../config/documentConstants.js";

/**
 * @description Implementasi Repository untuk model 'Group' menggunakan prisma.
 */
export class PrismaGroupRepository extends GroupRepository {
  constructor(prisma) {
    super();
    if (!prisma) {
      throw CommonError.InternalServerError("Prisma Client tidak ditemukan.");
    }
    this.prisma = prisma;
  }

  /**
   * @description Membuat Grup baru dan Anggota (admin) pertamanya dalam satu transaksi.
   * @param {string} adminId - ID pemilik (User ID).
   * @param {string} name - Nama grup.
   * @returns {Promise<object>} Objek grup yang baru dibuat.
   */
  async createWithAdmin(adminId, name) {
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const group = await tx.group.create({
          data: {
            name,
            adminId,
          },
        });

        await tx.groupMember.create({
          data: {
            groupId: group.id,
            userId: adminId,
            role: GroupRole.ADMIN,
          },
        });
        return group;
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal membuat grup di database: ${err.message}`);
    }
  }

  /**
   * @description Mencari satu grup berdasarkan ID-nya (INT).
   * Mengambil data lengkap: admin, members, documents (beserta signerRequests + signatureGroup).
   * @param {number} groupId - ID grup (INT).
   * @param {object} [options]
   * @param {boolean} [options.includeSignatureImages=false] - Bila true, fetch
   *   field `signatureImageUrl` (base64) dari signatureGroup untuk render
   *   preview di signing page. Default false untuk hemat payload — endpoint
   *   list/detail biasa tidak butuh ini.
   * @returns {Promise<object|null>} Objek grup detail atau null jika tidak ditemukan.
   */
  async findById(groupId, { includeSignatureImages = false } = {}) {
    try {
      // [BE-5] Conditional include `signatureGroup` — bila signing page butuh
      // image untuk render, pakai full include. Selain itu cuma metadata
      // ringan (id, status, signedAt) supaya response tidak load base64 image
      // ratusan KB per signature.
      const signatureGroupInclude = includeSignatureImages
        ? true
        : {
            select: {
              id: true,
              status: true,
              signedAt: true,
              signerId: true,
              pageNumber: true,
              positionX: true,
              positionY: true,
              width: true,
              height: true,
              method: true,
            },
          };

      const result = await this.prisma.group.findUnique({
        where: { id: groupId },
        include: {
          admin: {
            select: {
              id: true,
              name: true,
              email: true,
              userStatus: true,
            },
          },
          members: {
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
          },
          documents: {
            orderBy: { createdAt: "desc" },
            take: 100, // [GP-1] Safety cap = MAX_DOCS_PER_GROUP. Frontend belum punya pagination.
            include: {
              currentVersion: true,
              owner: {
                select: { id: true, name: true },
              },
              signerRequests: {
                include: {
                  user: { select: { id: true, name: true, profilePictureUrl: true } },
                  signatureGroup: signatureGroupInclude,
                },
              },
            },
          },
        },
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari grup: ${err.message}`);
    }
  }

  /**
   * @description Update data grup (whitelist field).
   * @param {number} groupId
   * @param {{name?: string, adminId?: string}} data
   */
  async update(groupId, data) {
    // Whitelist field untuk defense-in-depth
    const ALLOWED = new Set(["name", "adminId"]);
    const safeData = {};
    for (const [k, v] of Object.entries(data || {})) {
      if (ALLOWED.has(k)) safeData[k] = v;
    }
    if (Object.keys(safeData).length === 0) {
      throw CommonError.BadRequest("Tidak ada field valid untuk di-update.");
    }

    try {
      return await this.prisma.group.update({
        where: { id: groupId },
        data: safeData,
      });
    } catch (err) {
      if (err.code === "P2025") {
        throw CommonError.NotFound("Grup tidak ditemukan.");
      }
      throw CommonError.DatabaseError(`Gagal memperbarui grup: ${err.message}`);
    }
  }

  /**
   * [BE-4] Lightweight metadata + counts only — no nested relations.
   *
   * Sebelumnya frontend selalu panggil `findById` (heavy: members + 100 docs +
   * signerRequests + signatureGroup) bahkan untuk view yang cuma butuh nama +
   * member count + doc count. Endpoint baru `GET /groups/:id/summary` pakai
   * method ini untuk response ~5KB instead of 50-200KB.
   *
   * @param {number} groupId
   * @returns {Promise<object|null>} { id, name, createdAt, admin: {...}, _count: { members, documents } }
   */
  async findSummaryById(groupId) {
    try {
      return await this.prisma.group.findUnique({
        where: { id: groupId },
        select: {
          id: true,
          name: true,
          adminId: true,
          createdAt: true,
          updatedAt: true,
          admin: {
            select: {
              id: true,
              name: true,
              email: true,
              userStatus: true,
              profilePictureUrl: true,
            },
          },
          _count: {
            select: { members: true, documents: true },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari ringkasan grup: ${err.message}`);
    }
  }

  async countByAdminId(adminId) {
    try {
      const result = await this.prisma.group.count({
        where: { adminId },
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghitung jumlah grup admin: ${err.message}`);
    }
  }

  async deleteById(groupId) {
    try {
      await this.prisma.group.delete({
        where: { id: groupId },
      });
      return { count: 1 };
    } catch (err) {
      // Idempotent delete: record tidak ditemukan → tetap dianggap sukses.
      if (err.code === "P2025") {
        return { count: 0 };
      }
      throw CommonError.DatabaseError(`Gagal menghapus grup: ${err.message}`);
    }
  }

  /**
   * Mengambil dokumen grup dengan server-side pagination.
   * @param {number} groupId
   * @param {object} options - { page, limit, search, status, sortBy, includeSignatureImages }
   * @param {boolean} [options.includeSignatureImages=false] - [BE-5] Default false
   *   — endpoint list dokumen tidak perlu base64 signature image.
   * @returns {{ data, meta: { total, page, limit, totalPages } }}
   */
  async findDocumentsByGroupId(
    groupId,
    { page = 1, limit = 5, search = null, status = null, sortBy = "newest", includeSignatureImages = false } = {}
  ) {
    try {
      const skip = (page - 1) * limit;

      const where = {
        groupId,
        ...(status ? { status } : {}),
        ...(search ? { title: { contains: search, mode: "insensitive" } } : {}),
      };

      const orderBy =
        {
          newest: { createdAt: "desc" },
          oldest: { createdAt: "asc" },
          az: { title: "asc" },
          za: { title: "desc" },
          // status memakai urutan bisnis custom di bawah, lalu baru di-page.
          status: { createdAt: "desc" },
          // signers: sort by jumlah signer (relation count) di DB level
          signers: { signerRequests: { _count: "desc" } },
        }[sortBy] || { createdAt: "desc" };

      // [BE-5] Conditional include — sama dengan findById di atas.
      const signatureGroupInclude = includeSignatureImages
        ? true
        : {
            select: {
              id: true,
              status: true,
              signedAt: true,
              signerId: true,
              pageNumber: true,
              positionX: true,
              positionY: true,
              width: true,
              height: true,
              method: true,
            },
          };

      if (sortBy === "status") {
        // Pakai DocumentStatus enum — konsisten dengan konstanta domain
        const statusOrder = {
          [DocumentStatus.PENDING]: 0,
          [DocumentStatus.FINALIZING]: 1,
          [DocumentStatus.DRAFT]: 2,
          [DocumentStatus.COMPLETED]: 3,
          [DocumentStatus.ARCHIVED]: 4,
        };
        const allData = await this.prisma.document.findMany({
          where,
          orderBy: { createdAt: "desc" },
          include: {
            currentVersion: true,
            owner: { select: { id: true, name: true } },
            signerRequests: {
              include: {
                user: { select: { id: true, name: true, profilePictureUrl: true } },
                signatureGroup: signatureGroupInclude,
              },
            },
          },
        });

        allData.sort((a, b) => {
          const aOrder = statusOrder[a.status?.toLowerCase()] ?? 99;
          const bOrder = statusOrder[b.status?.toLowerCase()] ?? 99;
          if (aOrder !== bOrder) return aOrder - bOrder;
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        });

        return {
          data: allData.slice(skip, skip + limit),
          meta: {
            total: allData.length,
            page,
            limit,
            totalPages: Math.ceil(allData.length / limit),
          },
        };
      }

      const [data, total] = await this.prisma.$transaction([
        this.prisma.document.findMany({
          where,
          orderBy,
          skip,
          take: limit,
          include: {
            currentVersion: true,
            owner: { select: { id: true, name: true } },
            signerRequests: {
              include: {
                user: { select: { id: true, name: true, profilePictureUrl: true } },
                signatureGroup: signatureGroupInclude,
              },
            },
          },
        }),
        this.prisma.document.count({ where }),
      ]);

      return {
        data,
        meta: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
        },
      };
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil dokumen grup: ${err.message}`);
    }
  }
}

export default PrismaGroupRepository;