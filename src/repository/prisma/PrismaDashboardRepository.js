import DashboardRepository from "../interface/DashboardRepository.js";
import CommonError from "../../errors/CommonError.js";

/**
 * @class PrismaDashboardRepository
 * @description Implementasi Repository untuk mengambil data agregat Dashboard menggunakan Prisma ORM.
 */
export class PrismaDashboardRepository extends DashboardRepository {
  /**
   * @constructor
   * @param {import("@prisma/client").PrismaClient} prisma - Dependency Prisma Client yang di-inject.
   * @throws {CommonError} Jika Prisma Client tidak disediakan.
   */
  constructor(prisma) {
    super();
    if (!prisma) {
      throw CommonError.InternalServerError("Prisma Client harus disediakan.");
    }
    this.prisma = prisma;
  }

  /**
   * @function countAllStatuses
   * @description Menghitung jumlah dokumen yang dikelompokkan berdasarkan statusnya (draft, pending, completed).
   * @param {string} userId - ID pengguna.
   * @returns {Promise<Object>} Object berisi jumlah count per status.
   */
  async countAllStatuses(userId) {
    try {
      const result = await this.prisma.document.groupBy({
        by: ["status"],
        where: { userId: userId },
        _count: { status: true },
      });

      // Dinamis mengumpulkan semua status yang ada di database
      return result.reduce((acc, curr) => {
        acc[curr.status] = curr._count.status;
        return acc;
      }, {}); 
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghitung status dokumen: ${err.message}`);
    }
  }

  /**
   * @function findPendingSignatures
   * @description Mencari permintaan tanda tangan PERSONAL yang belum dikerjakan.
   */
  async findPendingSignatures(userId, limit = 5) {
    try {
      return await this.prisma.signaturePersonal.findMany({
        where: {
          signerId: userId,
          signatureImageUrl: "",
          documentVersion: {
            document: { status: "pending" },
          },
        },
        take: limit,
        orderBy: { signedAt: "desc" },
        select: {
          signedAt: true,
          documentVersion: {
            select: {
              document: {
                select: {
                  id: true,
                  title: true,
                  updatedAt: true,
                  owner: { select: { name: true, email: true } },
                },
              },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil pending signatures: ${err.message}`);
    }
  }

  /**
   * @function findActionRequiredDocuments
   * @description Mencari dokumen milik user yang masih draft/pending.
   */
  async findActionRequiredDocuments(userId, limit = 5) {
    try {
      return await this.prisma.document.findMany({
        where: {
          userId: userId,
          status: { in: ["draft", "pending"] },
        },
        take: limit,
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          title: true,
          status: true,
          updatedAt: true,
          owner: { select: { name: true, email: true } },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil dokumen action diperlukan: ${err.message}`);
    }
  }

  /**
   * @function findRecentUpdatedDocuments
   * @description Mengambil dokumen yang baru diperbarui oleh user.
   */
  async findRecentUpdatedDocuments(userId, limit = 5) {
    try {
      return await this.prisma.document.findMany({
        where: { userId: userId },
        take: limit,
        orderBy: { updatedAt: "desc" },
        select: { id: true, title: true, status: true, updatedAt: true, groupId: true },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil dokumen terbaru: ${err.message}`);
    }
  }

  /**
   * @function findRecentSignatures
   * @description Mengambil histori tanda tangan personal terbaru.
   */
  async findRecentSignatures(userId, limit = 5) {
    try {
      return await this.prisma.signaturePersonal.findMany({
        where: {
          signerId: userId,
          signatureImageUrl: { not: "" },
        },
        take: limit,
        orderBy: { signedAt: "desc" },
        select: {
          signedAt: true,
          documentVersion: {
            select: {
              document: {
                select: { id: true, title: true, status: true, groupId: true },
              },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil riwayat tanda tangan personal: ${err.message}`);
    }
  }

  /**
   * @function findRecentGroupSignatures
   */
  async findRecentGroupSignatures(userId, limit = 5) {
    try {
      return await this.prisma.signatureGroup.findMany({
        where: {
          signerId: userId,
          status: "signed",
        },
        take: limit,
        orderBy: { signedAt: "desc" },
        select: {
          signedAt: true,
          documentVersion: {
            select: {
              document: {
                select: { id: true, title: true, status: true, groupId: true },
              },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil riwayat tanda tangan grup: ${err.message}`);
    }
  }

  /**
   * @function findRecentPackageSignatures
   */
  async findRecentPackageSignatures(userId, limit = 5) {
    try {
      return await this.prisma.packageSignature.findMany({
        where: { signerId: userId },
        take: limit,
        orderBy: { createdAt: "desc" },
        select: {
          createdAt: true,
          packageDocument: {
            select: {
              package: { select: { id: true, title: true, status: true } },
              docVersion: {
                select: {
                  document: { select: { id: true, title: true } },
                },
              },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil riwayat tanda tangan paket: ${err.message}`);
    }
  }

  /**
   * @function findPendingPackageSignatures
   * @description Mencari paket milik user yang masih draft (perlu ditandatangani bulk).
   */
  async findPendingPackageSignatures(userId, limit = 5) {
    try {
      return await this.prisma.signingPackage.findMany({
        where: {
          userId: userId,
          status: "draft",
        },
        take: limit,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          title: true,
          createdAt: true,
          status: true,
          _count: { select: { documents: true } },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil pending package signatures: ${err.message}`);
    }
  }
}