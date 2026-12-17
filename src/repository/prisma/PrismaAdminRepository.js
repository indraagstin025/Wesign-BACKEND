import crypto from "node:crypto";
import AdminRepository from "../interface/AdminRepository.js";
import bcrypt from "bcrypt";
import CommonError from "../../errors/CommonError.js";
import { normalizeEmail } from "../../utils/emailHelper.js";
import logger from "../../utils/logger.js";

export class PrismaAdminRepository extends AdminRepository {
  constructor(prisma) {
    super();
    this.prisma = prisma;
  }

  /**
   * Mengambil satu user dengan field yang aman untuk audit diff.
   * Password dan hash tidak pernah dipilih.
   */
  async findUserById(userId) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        phoneNumber: true,
        title: true,
        company: true,
        address: true,
        profilePictureUrl: true,
        isSuperAdmin: true,
        userStatus: true,
        isVerified: true,
        googleId: true,
        authProvider: true,
        deletedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  /**
   * Mengambil seluruh path avatar user sebelum baris foto dihapus.
   */
  async findUserAvatarPaths(userId) {
    const [user, pictures] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { profilePictureUrl: true },
      }),
      this.prisma.userProfilePicture.findMany({
        where: { userId },
        select: { url: true },
      }),
    ]);

    const paths = new Set();
    if (user?.profilePictureUrl) paths.add(user.profilePictureUrl);
    for (const picture of pictures) {
      if (picture.url) paths.add(picture.url);
    }

    return [...paths];
  }

  /**
   * Menghapus baris riwayat foto dan melepaskan URL avatar user.
   * Dipanggil setelah soft delete user.
   */
  async purgeUserProfilePictures(userId) {
    return this.prisma.$transaction(async (tx) => {
      const deleted = await tx.userProfilePicture.deleteMany({ where: { userId } });
      await tx.user.update({
        where: { id: userId },
        data: { profilePictureUrl: null },
      });
      return deleted.count;
    });
  }

  async countActiveSuperAdmins(excludeUserId = null) {
    return this.prisma.user.count({
      where: {
        isSuperAdmin: true,
        deletedAt: null,
        userStatus: "ACTIVE",
        ...(excludeUserId ? { id: { not: excludeUserId } } : {}),
      },
    });
  }

  async findAllUsers({ page = 1, limit = 50, search = null } = {}) {
    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 50));
    const skip = (safePage - 1) * safeLimit;

    const where = search
      ? {
          OR: [
            { name: { contains: search, mode: "insensitive" } },
            { email: { contains: search, mode: "insensitive" } },
          ],
        }
      : {};

    const [data, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: {
          id: true,
          email: true,
          name: true,
          profilePictureUrl: true,
          isSuperAdmin: true,
          userStatus: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: safeLimit,
      }),
      typeof this.prisma.user.count === "function"
        ? this.prisma.user.count({ where })
        : Promise.resolve(0),
    ]);

    return {
      data,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }

  async createUser({ email, password, name, isSuperAdmin = false }) {
    // Hash password
    let hashedPassword = null;
    if (password) {
        hashedPassword = await bcrypt.hash(password, 12);
    }

    try {
      return await this.prisma.user.create({
        data: {
          id: crypto.randomUUID(),
          email: normalizeEmail(email),
          password: hashedPassword,
          name,
          isSuperAdmin,
        },
        select: {
          id: true,
          email: true,
          name: true,
          isSuperAdmin: true,
          userStatus: true,
          createdAt: true,
        },
      });
    } catch (dbError) {
      throw CommonError.DatabaseError(`Gagal menyimpan profil user: ${dbError.message}`);
    }
  }

  async deleteUserById(userId) {
    try {
      return await this.prisma.user.delete({ where: { id: userId } });
    } catch (dbError) {
      if (dbError.code === "P2025") {
        throw CommonError.NotFound(`User dengan ID ${userId} tidak ditemukan di database lokal.`);
      }
      // [FASE-4] P2003: user masih memiliki relasi FK aktif (dokumen, paket, dll)
      if (dbError.code === "P2003") {
        throw CommonError.Conflict("User masih memiliki data aktif dan tidak dapat dihapus. Pastikan semua dokumen dan paket user telah dihapus terlebih dahulu.");
      }
      throw CommonError.DatabaseError(dbError.message);
    }
  }

  async updateUserById(userId, dataToUpdate) {
    const prismaUpdateData = { ...dataToUpdate };

    if (Object.prototype.hasOwnProperty.call(prismaUpdateData, "email") && prismaUpdateData.email !== undefined) {
      prismaUpdateData.email = normalizeEmail(prismaUpdateData.email);
    }

    // Hash password if updating
    if (prismaUpdateData.password) {
      prismaUpdateData.password = await bcrypt.hash(prismaUpdateData.password, 12);
    }

    try {
      return await this.prisma.user.update({
        where: { id: userId },
        data: prismaUpdateData,
        select: {
          id: true,
          email: true,
          name: true,
          phoneNumber: true,
          title: true,
          company: true,
          address: true,
          isSuperAdmin: true,
          userStatus: true,
          isVerified: true,
          updatedAt: true,
        },
      });
    } catch (dbError) {
      if (dbError.code === "P2025") {
        throw CommonError.NotFound(`User dengan ID ${userId} tidak ditemukan.`);
      }
      throw CommonError.DatabaseError(`Gagal update profil user: ${dbError.message}`);
    }
  }

  /**
   * Mencabut seluruh refresh token user. Dipakai saat admin mengubah
   * password atau menonaktifkan akun.
   *
   * @param {string} userId
   */
  async revokeAllUserSessions(userId) {
    if (!userId) return { count: 0 };
    return this.prisma.refreshToken.updateMany({
      where: { userId, isRevoked: false },
      data: { isRevoked: true, revokedAt: new Date() },
    });
  }

  /**
   * Mengambil statistik ringkas sistem (Total User, Dokumen, dll).
   *
   * [BE-23] Sebelumnya `signaturePersonal.count()` lalu `.then()` chain ke
   * `signatureGroup.count()` — pattern sequential dalam slot Promise.all.
   * 3 count pertama paralel, tapi count signature jalan sequential di
   * dalam → durasi 4 query (3 paralel + 2 sequential).
   *
   * Sekarang: 5 count semua paralel via single Promise.all → ~50ms saved
   * di endpoint admin stats.
   */
  async getSystemStats() {
    try {
      const [totalUsers, totalDocuments, totalGroups, sigPersonal, sigGroup] = await Promise.all([
        this.prisma.user.count(),
        this.prisma.document.count(),
        this.prisma.group.count(),
        this.prisma.signaturePersonal.count(),
        this.prisma.signatureGroup.count(),
      ]);

      return {
        totalUsers,
        totalDocuments,
        totalGroups,
        totalSignatures: sigPersonal + sigGroup,
      };
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mengambil statistik: ${error.message}`);
    }
  }

  /**
   * Menghapus dokumen secara paksa (Hard delete — bypass soft-delete extension).
   *
   * [CR-2] Sebelumnya pakai `prisma.document.delete()` yang ter-intercept oleh
   * `softDeleteMiddleware` → operasi delete diubah menjadi `update { deletedAt }`.
   * Akibatnya admin moderation tidak benar-benar menghapus dokumen — pengguna
   * pelanggar tetap bisa lihat di trash dan restore.
   *
   * Sekarang: raw SQL DELETE untuk bypass extension. Return list URL versi
   * (sebelum cascade delete) agar service layer bisa cleanup file fisik
   * di Backblaze (best-effort).
   *
   * @param {string} documentId
   * @returns {Promise<{success: boolean, fileUrls: string[]}>}
   */
  async forceDeleteDocument(documentId) {
    try {
      // 1. Ambil URL semua versi sebelum cascade delete (bypass auto-filter dengan raw query).
      const versions = await this.prisma.$queryRaw`
        SELECT "url" FROM "public"."document_versions"
        WHERE "document_id" = ${documentId}::uuid
      `;
      const fileUrls = versions.map((v) => v.url).filter(Boolean);

      // 2. Hard delete via raw query — cascade akan hapus document_versions,
      //    group_document_signers, signatures_personal, signatures_group, dll
      //    sesuai onDelete: Cascade di schema.
      const result = await this.prisma.$executeRaw`
        DELETE FROM "public"."documents" WHERE "id" = ${documentId}::uuid
      `;

      if (result === 0) {
        throw CommonError.NotFound("Dokumen tidak ditemukan.");
      }

      return { success: true, fileUrls };
    } catch (error) {
      if (error instanceof CommonError) throw error;
      throw CommonError.DatabaseError(`Gagal menghapus dokumen secara paksa: ${error.message}`);
    }
  }

  /**
   * Mengambil semua dokumen untuk keperluan moderasi admin (paginated).
   *
   * [H-11] Sebelumnya tanpa pagination — load semua dokumen sekaligus.
   * Untuk produksi dengan ribuan dokumen, ini memicu OOM/latency tinggi.
   * Sekarang server-side pagination dengan default sama seperti
   * `findDeletedDocuments`. Backward compatible: caller lama tanpa argumen
   * dapat default page=1, limit=10.
   *
   * @param {{page?:number, limit?:number, search?:string, status?:string}} [options]
   */
  async findAllDocuments({ page = 1, limit = 10, search = null, status = null } = {}) {
    try {
      const skip = (page - 1) * limit;

      const where = {
        ...(status ? { status } : {}),
        ...(search
          ? {
              OR: [
                { title: { contains: search, mode: "insensitive" } },
                { type: { contains: search, mode: "insensitive" } },
              ],
            }
          : {}),
      };

      const [data, total] = await this.prisma.$transaction([
        this.prisma.document.findMany({
          where,
          orderBy: { createdAt: "desc" },
          skip,
          take: limit,
          include: {
            owner: { select: { name: true, email: true } },
            group: { select: { name: true } },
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
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mengambil daftar dokumen: ${error.message}`);
    }
  }

  async getTrafficStats() {
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    try {
      return await this.prisma.$queryRaw`
        SELECT
          DATE_TRUNC('hour', "created_at") AS "bucket",
          COUNT(*)::int AS "count"
        FROM "public"."api_request_logs"
        WHERE "created_at" >= ${twentyFourHoursAgo}
        GROUP BY 1
        ORDER BY 1 ASC
      `;
    } catch (error) {
      logger.error(`Gagal ambil traffic stats: ${error.message}`);
      return []; // Return array kosong jika gagal, jangan throw error agar dashboard tetap jalan
    }
  }

  /**
   * [L-4] Hitung tren growth (% perubahan) untuk metric utama.
   *
   * Bandingkan 7 hari terakhir vs 7 hari sebelumnya. Bila baseline 0,
   * return 0 (hindari divide-by-zero / Infinity yang membingungkan UI).
   *
   * Sebelumnya pakai hardcoded `dummyTrends: { users: 12.5, documents: 5.4, ... }`.
   *
   * @returns {Promise<{users: number, documents: number, groups: number, verifications: number}>}
   *   Persentase growth dalam range biasanya -100..+inf, di-round ke 1 desimal.
   */
  async getTrendsStats() {
    try {
      const now = new Date();
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

      const calcPercent = (last, prev) => {
        if (prev === 0) {
          // No baseline → tidak fair tampil sebagai growth %.
          // Return 100 bila ada record baru, 0 bila keduanya 0.
          return last > 0 ? 100 : 0;
        }
        return Number((((last - prev) / prev) * 100).toFixed(1));
      };

      const [
        usersLast,
        usersPrev,
        docsLast,
        docsPrev,
        groupsLast,
        groupsPrev,
        sigPersonalLast,
        sigPersonalPrev,
        sigGroupLast,
        sigGroupPrev,
      ] = await Promise.all([
        this.prisma.user.count({ where: { createdAt: { gte: sevenDaysAgo } } }),
        this.prisma.user.count({ where: { createdAt: { gte: fourteenDaysAgo, lt: sevenDaysAgo } } }),
        this.prisma.document.count({ where: { createdAt: { gte: sevenDaysAgo } } }),
        this.prisma.document.count({ where: { createdAt: { gte: fourteenDaysAgo, lt: sevenDaysAgo } } }),
        this.prisma.group.count({ where: { createdAt: { gte: sevenDaysAgo } } }),
        this.prisma.group.count({ where: { createdAt: { gte: fourteenDaysAgo, lt: sevenDaysAgo } } }),
        this.prisma.signaturePersonal.count({ where: { signedAt: { gte: sevenDaysAgo } } }),
        this.prisma.signaturePersonal.count({ where: { signedAt: { gte: fourteenDaysAgo, lt: sevenDaysAgo } } }),
        this.prisma.signatureGroup.count({ where: { signedAt: { gte: sevenDaysAgo } } }),
        this.prisma.signatureGroup.count({ where: { signedAt: { gte: fourteenDaysAgo, lt: sevenDaysAgo } } }),
      ]);

      return {
        users: calcPercent(usersLast, usersPrev),
        documents: calcPercent(docsLast, docsPrev),
        groups: calcPercent(groupsLast, groupsPrev),
        verifications: calcPercent(sigPersonalLast + sigGroupLast, sigPersonalPrev + sigGroupPrev),
      };
    } catch (error) {
      logger.error(`Gagal ambil trends stats: ${error.message}`);
      // Fallback ke 0 agar dashboard tetap jalan.
      return { users: 0, documents: 0, groups: 0, verifications: 0 };
    }
  }
  /**
   * Mengambil laporan user dengan pagination dan filter status.
   */
  async findAllReports(page = 1, limit = 10, status = null) {
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 10;
    const where = status ? { status } : {};

    const [data, total] = await this.prisma.$transaction([
      this.prisma.userReport.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
        include: {
          user: {
            select: { name: true, email: true, profilePictureUrl: true },
          },
        },
      }),
      this.prisma.userReport.count({ where }),
    ]);

    return {
      data,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }

  /**
   * Mengambil satu laporan untuk audit status lama/baru.
   */
  async findReportById(reportId) {
    return this.prisma.userReport.findUnique({
      where: { id: reportId },
      select: { id: true, status: true, userId: true, title: true },
    });
  }

  /**
   * Mengupdate status laporan user
   */
  async updateReportStatus(reportId, newStatus) {
    try {
      return await this.prisma.userReport.update({
        where: { id: reportId },
        data: { status: newStatus },
      });
    } catch (error) {
      if (error.code === "P2025") {
        throw CommonError.NotFound(`Laporan dengan ID ${reportId} tidak ditemukan.`);
      }
      throw CommonError.DatabaseError(`Gagal update laporan: ${error.message}`);
    }
  }

  // ── Trash Management (Soft Delete) ──────────────────────────────────────

  /**
   * Mengambil dokumen yang sudah di-soft-delete (trash).
   */
  async findDeletedDocuments({ page = 1, limit = 10 } = {}) {
    const skip = (page - 1) * limit;
    const where = { deletedAt: { not: null } };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.document.findMany({
        where,
        orderBy: { deletedAt: "desc" },
        skip,
        take: limit,
        include: {
          owner: { select: { id: true, name: true, email: true } },
          group: { select: { id: true, name: true } },
        },
      }),
      this.prisma.document.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Restore dokumen dari trash (set deletedAt = null).
   */
  async restoreDocument(documentId) {
    try {
      return await this.prisma.document.update({
        where: { id: documentId, deletedAt: { not: null } },
        data: { deletedAt: null },
      });
    } catch (error) {
      if (error.code === "P2025") {
        throw CommonError.NotFound("Dokumen tidak ditemukan di trash.");
      }
      throw CommonError.DatabaseError(`Gagal restore dokumen: ${error.message}`);
    }
  }

  /**
   * Hard delete dokumen secara permanen (bypass soft delete middleware).
   */
  async hardDeleteDocument(documentId) {
    try {
      const versions = await this.prisma.$queryRaw`
        SELECT "url", "storage_key" FROM "public"."document_versions"
        WHERE "document_id" = ${documentId}::uuid
      `;
      const fileKeys = versions.map((v) => v.storage_key || v.url).filter(Boolean);

      const deleted = await this.prisma.$executeRaw`
        DELETE FROM "public"."documents" WHERE "id" = ${documentId}::uuid
      `;
      if (deleted === 0) {
        throw CommonError.NotFound("Dokumen tidak ditemukan di trash.");
      }

      return { success: true, fileKeys };
    } catch (error) {
      if (error instanceof CommonError) throw error;
      throw CommonError.DatabaseError(`Gagal hard delete dokumen: ${error.message}`);
    }
  }
}
