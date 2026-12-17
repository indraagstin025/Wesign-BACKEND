/**
 * Cron Jobs Index
 * Import dan inisialisasi semua cron jobs di sini.
 */
import { cleanupDeletedRecords } from "./cleanupDeletedRecords.js";
import { cleanupExpiredLocks } from "./cleanupExpiredLocks.js";
import { cleanupExpiredAuthTokens } from "./cleanupExpiredAuthTokens.js";
import { cleanupOldApiLogs } from "./cleanupOldApiLogs.js";
import logger from "../utils/logger.js";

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
  logger.info("[Cron] Initializing all cron jobs...");

  const { prisma, fileStorage } = deps;

  if (prisma && fileStorage) {
    const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;

    unrefTimer(setTimeout(() => {
      cleanupDeletedRecords(prisma, fileStorage).catch((err) => {
        logger.error(`[Cron] Cleanup deleted records gagal: ${err.message}`);
      });
    }, 60_000));

    unrefTimer(setInterval(() => {
      cleanupDeletedRecords(prisma, fileStorage).catch((err) => {
        logger.error(`[Cron] Cleanup deleted records gagal: ${err.message}`);
      });
    }, TWENTY_FOUR_HOURS));

    logger.info("[Cron] Cleanup deleted records: setiap 24 jam (retensi 30 hari)");
  }

  if (prisma) {
    const THIRTY_MINUTES = 30 * 60 * 1000;

    unrefTimer(setTimeout(() => {
      cleanupExpiredLocks(prisma).catch((err) => {
        logger.error(`[Cron] Cleanup expired locks gagal: ${err.message}`);
      });
    }, 2 * 60 * 1000));

    unrefTimer(setInterval(() => {
      cleanupExpiredLocks(prisma).catch((err) => {
        logger.error(`[Cron] Cleanup expired locks gagal: ${err.message}`);
      });
    }, THIRTY_MINUTES));

    logger.info("[Cron] Cleanup expired locks: setiap 30 menit (skip-if-empty)");

    const SIX_HOURS = 6 * 60 * 60 * 1000;

    unrefTimer(setTimeout(() => {
      cleanupExpiredAuthTokens(prisma).then((result) => {
        if (result.verificationTokens || result.refreshTokens) {
          logger.info(
            `[Cron] Hapus token auth: ${result.verificationTokens} verification, ${result.refreshTokens} refresh`,
          );
        }
      }).catch((err) => {
        logger.error(`[Cron] Cleanup token auth gagal: ${err.message}`);
      });
    }, 5 * 60 * 1000));

    unrefTimer(setInterval(() => {
      cleanupExpiredAuthTokens(prisma).catch((err) => {
        logger.error(`[Cron] Cleanup token auth gagal: ${err.message}`);
      });
    }, SIX_HOURS));

    logger.info("[Cron] Cleanup token auth: setiap 6 jam");

    const TWENTY_FOUR_HOURS_LOGS = 24 * 60 * 60 * 1000;
    unrefTimer(setTimeout(() => {
      cleanupOldApiLogs(prisma).catch((err) => {
        logger.error(`[Cron] Cleanup api_request_logs gagal: ${err.message}`);
      });
    }, 3 * 60 * 1000));

    unrefTimer(setInterval(() => {
      cleanupOldApiLogs(prisma).catch((err) => {
        logger.error(`[Cron] Cleanup api_request_logs gagal: ${err.message}`);
      });
    }, TWENTY_FOUR_HOURS_LOGS));

    logger.info("[Cron] Cleanup api_request_logs: setiap 24 jam (retensi 30 hari)");
  }

  logger.info("[Cron] All cron jobs initialized.");
};

export default initAllCronJobs;
