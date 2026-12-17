import AuditLogRepository from "../interface/AuditLogRepository.js";
import CommonError from "../../errors/CommonError.js";
import logger from "../../utils/logger.js";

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
      logger.error(`[AuditLog] Gagal menyimpan log ke DB: ${error.message}`);
      return null;
    }
  }

  /**
   * Mengambil daftar audit log dengan filter targetType/targetId opsional dan paginasi.
   */
  async findAllLogs(page = 1, limit = 10, filters = {}) {
    try {
      const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
      const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 10));
      const skip = (safePage - 1) * safeLimit;
      const where = {};
      if (filters.targetType) where.targetType = filters.targetType;
      if (filters.targetId) where.targetId = String(filters.targetId);
      if (filters.actorId) where.actorId = filters.actorId;
      if (filters.action) where.action = filters.action;

      // Jalankan 2 query secara paralel: Ambil Data & Hitung Total
      const [data, total] = await this.prisma.$transaction([
        this.prisma.auditLog.findMany({
          where,
          skip,
          take: safeLimit,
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
          page: safePage,
          limit: safeLimit,
          totalPages: Math.ceil(total / safeLimit),
        },
      };
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mengambil audit log: ${error.message}`);
    }
  }
}

export default PrismaAuditLogRepository;