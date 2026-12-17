/**
 * Cron Jobs Index
 * Import dan inisialisasi semua cron jobs di sini.
 */
import { cleanupDeletedRecords } from "./cleanupDeletedRecords.js";
import { cleanupExpiredLocks } from "./cleanupExpiredLocks.js";
import { cleanupExpiredAuthTokens } from "./cleanupExpiredAuthTokens.js";
import { cleanupOldApiLogs } from "./cleanupOldApiLogs.js";

const unrefTimer = (timer) => {
  timer.unref?.();
  return timer;
};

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
    unrefTimer(setTimeout(() => {
      cleanupDeletedRecords(prisma, fileStorage).catch((err) => {
        console.error("[Cron] Cleanup deleted records gagal:", err.message);
      });
    }, 60_000));

    // Lalu jalankan setiap 24 jam
    unrefTimer(setInterval(() => {
      cleanupDeletedRecords(prisma, fileStorage).catch((err) => {
        console.error("[Cron] Cleanup deleted records gagal:", err.message);
      });
    }, TWENTY_FOUR_HOURS));

    console.log("  📋 [Cron] Cleanup deleted records: setiap 24 jam (retensi 30 hari)");
  }

  // [L-5][BE-8] Cleanup expired PIN verification locks.
  //
  // [BE-8] Interval naik dari 5 menit ke 30 menit:
  //   - Lock TTL = 30 menit, jadi user max tertahan 60 menit walau cron miss 1 cycle
  //   - Skip-if-empty pattern di cleanupExpiredLocks (findFirst dulu)
  //   - Total query/hari: 864 → 144 (worst case) atau ~30 (idle hours)
  if (prisma) {
    const THIRTY_MINUTES = 30 * 60 * 1000;

    // Jalankan pertama kali setelah 2 menit.
    unrefTimer(setTimeout(() => {
      cleanupExpiredLocks(prisma).catch((err) => {
        console.error("[Cron] Cleanup expired locks gagal:", err.message);
      });
    }, 2 * 60 * 1000));

    unrefTimer(setInterval(() => {
      cleanupExpiredLocks(prisma).catch((err) => {
        console.error("[Cron] Cleanup expired locks gagal:", err.message);
      });
    }, THIRTY_MINUTES));

    console.log("  🔓 [Cron] Cleanup expired locks: setiap 30 menit (skip-if-empty)");

    // Token autentikasi kedaluwarsa tidak boleh menumpuk di database.
    const SIX_HOURS = 6 * 60 * 60 * 1000;

    unrefTimer(setTimeout(() => {
      cleanupExpiredAuthTokens(prisma).then((result) => {
        if (result.verificationTokens || result.refreshTokens) {
          console.log(
            `  🧹 [Cron] Hapus token auth: ${result.verificationTokens} verification, ${result.refreshTokens} refresh`,
          );
        }
      }).catch((err) => {
        console.error("[Cron] Cleanup token auth gagal:", err.message);
      });
    }, 5 * 60 * 1000));

    unrefTimer(setInterval(() => {
      cleanupExpiredAuthTokens(prisma).catch((err) => {
        console.error("[Cron] Cleanup token auth gagal:", err.message);
      });
    }, SIX_HOURS));

    console.log("  🧹 [Cron] Cleanup token auth: setiap 6 jam");

    const TWENTY_FOUR_HOURS_LOGS = 24 * 60 * 60 * 1000;
    unrefTimer(setTimeout(() => {
      cleanupOldApiLogs(prisma).catch((err) => {
        console.error("[Cron] Cleanup api_request_logs gagal:", err.message);
      });
    }, 3 * 60 * 1000));

    unrefTimer(setInterval(() => {
      cleanupOldApiLogs(prisma).catch((err) => {
        console.error("[Cron] Cleanup api_request_logs gagal:", err.message);
      });
    }, TWENTY_FOUR_HOURS_LOGS));

    console.log("  📊 [Cron] Cleanup api_request_logs: setiap 24 jam (retensi 30 hari)");
  }

  console.log("✅ [Cron] All cron jobs initialized.");
};

export default initAllCronJobs;
