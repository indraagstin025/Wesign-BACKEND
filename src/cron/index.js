/**
 * Cron Jobs Index
 * Import dan inisialisasi semua cron jobs di sini.
 */
import { cleanupDeletedRecords } from "./cleanupDeletedRecords.js";
import { cleanupExpiredLocks } from "./cleanupExpiredLocks.js";

/**
 * @param {object} deps - Dependencies yang di-inject dari app.js
 * @param {import('@prisma/client').PrismaClient} deps.prisma
 * @param {object} deps.fileStorage
 */
export const initAllCronJobs = (deps = {}) => {
  console.log("🕐 [Cron] Initializing all cron jobs...");

  const { prisma, fileStorage } = deps;

  // Cleanup soft-deleted documents > 30 hari — jalan setiap hari jam 02:00
  if (prisma && fileStorage) {
    const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;

    // Jalankan pertama kali setelah 1 menit (beri waktu server startup)
    setTimeout(() => {
      cleanupDeletedRecords(prisma, fileStorage);
    }, 60_000);

    // Lalu jalankan setiap 24 jam
    setInterval(() => {
      cleanupDeletedRecords(prisma, fileStorage);
    }, TWENTY_FOUR_HOURS);

    console.log("  📋 [Cron] Cleanup deleted records: setiap 24 jam (retensi 30 hari)");
  }

  // [L-5] Cleanup expired PIN verification locks — jalan setiap 5 menit.
  if (prisma) {
    const FIVE_MINUTES = 5 * 60 * 1000;

    // Jalankan pertama kali setelah 2 menit.
    setTimeout(() => {
      cleanupExpiredLocks(prisma);
    }, 2 * 60 * 1000);

    setInterval(() => {
      cleanupExpiredLocks(prisma);
    }, FIVE_MINUTES);

    console.log("  🔓 [Cron] Cleanup expired locks: setiap 5 menit");
  }

  console.log("✅ [Cron] All cron jobs initialized.");
};

export default initAllCronJobs;
