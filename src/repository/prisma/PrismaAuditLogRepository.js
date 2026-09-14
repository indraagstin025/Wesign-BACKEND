import AuditLogRepository from "../interface/AuditLogRepository.js";
import CommonError from "../../errors/CommonError.js";

export class PrismaAuditLogRepository extends AuditLogRepository {
  constructor(prisma) {
    super();
    this.prisma = prisma;
  }

  /**
   * Mencatat aktivitas admin/sistem dengan snapshot (previousData & newData)
   * serta targetType: AuditTargetType (UU ITE & PP 71/2019 compliance).
   */
  async createLog(data) {
    try {
      return await this.prisma.auditLog.create({
        data: {
          action: data.action,
          actor: { connect: { id: data.actorId } },
          targetId: data.targetId ? String(data.targetId) : null,
          targetType: data.targetType || null,
          previousData: data.previousData !== undefined ? data.previousData : undefined,
          newData: data.newData !== undefined ? data.newData : undefined,
          description: data.description || null,
          ipAddress: data.ipAddress || null,
          userAgent: data.userAgent || null,
        },
      });
    } catch (error) {
      console.error("[AuditLog] Gagal menyimpan log ke DB:", error.message);
      return null;
    }
  }

  /**
   * Mengambil daftar audit log dengan filter targetType/targetId opsional dan paginasi.
   */
  async findAllLogs(page = 1, limit = 10, filters = {}) {
    try {
      const skip = (page - 1) * limit;
      const where = {};
      if (filters.targetType) where.targetType = filters.targetType;
      if (filters.targetId) where.targetId = String(filters.targetId);
      if (filters.actorId) where.actorId = filters.actorId;
      if (filters.action) where.action = filters.action;

      // Jalankan 2 query secara paralel: Ambil Data & Hitung Total
      const [data, total] = await this.prisma.$transaction([
        this.prisma.auditLog.findMany({
          where,
          skip: skip,
          take: limit,
          orderBy: { createdAt: "desc" },
          include: {
            actor: { select: { id: true, name: true, email: true } },
          },
        }),
        this.prisma.auditLog.count({ where }),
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
      throw CommonError.DatabaseError(`Gagal mengambil audit log: ${error.message}`);
    }
  }
}

export default PrismaAuditLogRepository;