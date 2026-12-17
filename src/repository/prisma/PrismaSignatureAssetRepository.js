import SignatureAssetRepository from "../interface/SignatureAssetRepository.js";
import CommonError from "../../errors/CommonError.js";

/**
 * @class PrismaSignatureAssetRepository
 * @description Repository untuk CRUD SignatureAsset (saved signatures/paraf/stamp/text).
 */
export class PrismaSignatureAssetRepository extends SignatureAssetRepository {
  constructor(prisma) {
    super();
    if (!prisma) throw CommonError.InternalServerError("PrismaClient harus disediakan.");
    this.prisma = prisma;
  }

  async create(data) {
    try {
      return await this.prisma.signatureAsset.create({ data });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal membuat signature asset: ${err.message}`);
    }
  }

  async createWithDefault(data, shouldBeDefault = false, maxQuota = null) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (maxQuota && typeof tx.$queryRaw === "function") {
          await tx.$queryRaw`SELECT id FROM "public"."users" WHERE id = ${data.userId}::uuid FOR UPDATE`;
          const count = await tx.signatureAsset.count({
            where: { userId: data.userId, type: data.type },
          });
          if (count >= maxQuota) {
            throw CommonError.BadRequest(`Batas maksimal ${maxQuota} asset per tipe tercapai.`);
          }
        }

        if (shouldBeDefault) {
          await tx.signatureAsset.updateMany({
            where: { userId: data.userId, type: data.type, isDefault: true },
            data: { isDefault: false },
          });
        }
        return tx.signatureAsset.create({ data });
      });
    } catch (err) {
      if (err instanceof CommonError) throw err;
      throw CommonError.DatabaseError(`Gagal membuat signature asset: ${err.message}`);
    }
  }

  async findByUser(userId, type = null) {
    try {
      const where = { userId };
      if (type) where.type = type;
      return await this.prisma.signatureAsset.findMany({
        where,
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil signature assets: ${err.message}`);
    }
  }

  async findById(id) {
    try {
      return await this.prisma.signatureAsset.findUnique({ where: { id } });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil signature asset: ${err.message}`);
    }
  }

  async findByStorageKey(userId, storageKey) {
    try {
      return await this.prisma.signatureAsset.findFirst({
        where: { userId, storageKey },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil signature asset by storage key: ${err.message}`);
    }
  }

  async unsetDefaults(userId, type) {
    try {
      return await this.prisma.signatureAsset.updateMany({
        where: { userId, type, isDefault: true },
        data: { isDefault: false },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal un-set default: ${err.message}`);
    }
  }

  /**
   * Set asset sebagai default. Atomic — bila gagal di tengah, semua isDefault
   *   tetap konsisten (tidak ada state "semua false" yang stuck).
   *
   * [BE-28] Sebelumnya 2 query sequential di luar transaksi. Risk: kalau
   *   `update` ke-2 gagal (network glitch, deadlock), state DB inconsistent —
   *   semua isDefault sudah false dari `updateMany`, tapi tidak ada yang true
   *   lagi. Sekarang `$transaction` rollback otomatis bila ada error di tengah.
   */
  async setDefault(id, userId, type) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.signatureAsset.updateMany({
          where: { userId, type, isDefault: true },
          data: { isDefault: false },
        });
        return await tx.signatureAsset.update({
          where: { id },
          data: { isDefault: true },
        });
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal set default: ${err.message}`);
    }
  }

  async delete(id) {
    try {
      return await this.prisma.signatureAsset.delete({ where: { id } });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghapus signature asset: ${err.message}`);
    }
  }

  async countByUserAndType(userId, type) {
    try {
      return await this.prisma.signatureAsset.count({ where: { userId, type } });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghitung assets: ${err.message}`);
    }
  }
}
