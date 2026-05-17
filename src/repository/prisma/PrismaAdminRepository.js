import bcrypt from "bcrypt";
import CommonError from "../../errors/CommonError.js";

export class PrismaAdminRepository {
  constructor(prisma) {
    this.prisma = prisma;
  }

  async findAllUsers() {
    return this.prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        profilePictureUrl: true,
        isSuperAdmin: true,
        createdAt: true,
      },
      orderBy: {
        createdAt: "desc",
      },
    });
  }

  async createUser({ email, password, name, isSuperAdmin = false }) {
    // Generate UUID manually since Prisma normally expects DB generated or we can let Prisma default it if schema has `id String @id @default(uuid())`
    // However, Supabase UUID was provided auth.users.id. We can use a UUID generator.
    // Let Prisma generate it by omitting `id`.
    
    // Hash password
    let hashedPassword = null;
    if (password) {
        hashedPassword = await bcrypt.hash(password, 10);
    }

    try {
      return await this.prisma.user.create({
        data: {
          email,
          password: hashedPassword,
          name,
          isSuperAdmin,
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
      throw CommonError.DatabaseError(dbError.message);
    }
  }

  async updateUserById(userId, dataToUpdate) {
    const prismaUpdateData = { ...dataToUpdate };
    
    // Hash password if updating
    if (prismaUpdateData.password) {
        prismaUpdateData.password = await bcrypt.hash(prismaUpdateData.password, 10);
    }

    try {
      return await this.prisma.user.update({
        where: { id: userId },
        data: prismaUpdateData,
      });
    } catch (dbError) {
      if (dbError.code === "P2025") {
        throw CommonError.NotFound(`User dengan ID ${userId} tidak ditemukan.`);
      }
      throw CommonError.DatabaseError(`Gagal update profil user: ${dbError.message}`);
    }
  }

  /**
   * Mengambil statistik ringkas sistem (Total User, Dokumen, dll).
   */
  async getSystemStats() {
    try {
      const [totalUsers, totalDocuments, totalGroups, totalSignatures] = await Promise.all([
        this.prisma.user.count(),
        this.prisma.document.count(),
        this.prisma.group.count(),
        this.prisma.signaturePersonal.count().then((c1) => this.prisma.signatureGroup.count().then((c2) => c1 + c2)),
      ]);

      return { totalUsers, totalDocuments, totalGroups, totalSignatures };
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
    const twentyFourHoursAgo = new Date(new Date() - 24 * 60 * 60 * 1000);

    try {
      return await this.prisma.apiRequestLog.findMany({
        where: {
          createdAt: {
            gte: twentyFourHoursAgo,
          },
        },
        select: {
          createdAt: true, // Kita hanya butuh waktu request-nya
        },
      });
    } catch (error) {
      console.error("Gagal ambil traffic stats:", error);
      return []; // Return array kosong jika gagal, jangan throw error agar dashboard tetap jalan
    }
  }
  /**
   * Mengambil semua laporan user dengan pagination (optional)
   */
  async findAllReports() {
    return this.prisma.userReport.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        user: {
          select: { name: true, email: true, profilePictureUrl: true },
        },
      },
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
      await this.prisma.$executeRaw`DELETE FROM "public"."documents" WHERE "id" = ${documentId}::uuid`;
      return { success: true };
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal hard delete dokumen: ${error.message}`);
    }
  }
}
