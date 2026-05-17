import CommonError from "../../errors/CommonError.js";

/**
 * @class PrismaSignatureAssetRepository
 * @description Repository untuk CRUD SignatureAsset (saved signatures/paraf/stamp/text).
 */
export class PrismaSignatureAssetRepository {
  constructor(prisma) {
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

  async setDefault(id, userId, type) {
    try {
      // Un-set semua default untuk tipe ini
      await this.prisma.signatureAsset.updateMany({
        where: { userId, type, isDefault: true },
        data: { isDefault: false },
      });
      // Set yang baru sebagai default
      return await this.prisma.signatureAsset.update({
        where: { id },
        data: { isDefault: true },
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
