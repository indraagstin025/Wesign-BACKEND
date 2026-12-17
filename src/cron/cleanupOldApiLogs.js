import logger from "../utils/logger.js";

const DEFAULT_RETENTION_DAYS = 30;

/**
 * Membersihkan log traffic API lama (`api_request_logs`) sesuai masa retensi
 * agar ukuran tabel analitik tidak membengkak di produksi (`PERF-03`).
 *
 * Menggunakan pola skip-if-empty terlebih dahulu agar tidak memicu write
 * lock pada jam sepi bila belum ada log yang melewati batas retensi.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {number} [retentionDays]
 * @returns {Promise<{ deletedCount: number }>}
 */
export const cleanupOldApiLogs = async (
  prisma,
  retentionDays = Number(process.env.API_LOG_RETENTION_DAYS) || DEFAULT_RETENTION_DAYS,
) => {
  if (!prisma?.apiRequestLog) return { deletedCount: 0 };

  const safeDays = Math.max(1, Number(retentionDays) || DEFAULT_RETENTION_DAYS);
  const cutoffDate = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

  const hasExpiredLog = await prisma.apiRequestLog.findFirst({
    where: { createdAt: { lt: cutoffDate } },
    select: { id: true },
  });

  if (!hasExpiredLog) {
    return { deletedCount: 0 };
  }

  const result = await prisma.apiRequestLog.deleteMany({
    where: { createdAt: { lt: cutoffDate } },
  });

  if (result.count > 0) {
    logger.info(`[Cron] Cleanup api_request_logs: ${result.count} log (> ${safeDays} hari) dihapus.`);
  }

  return { deletedCount: result.count };
};

export default cleanupOldApiLogs;
