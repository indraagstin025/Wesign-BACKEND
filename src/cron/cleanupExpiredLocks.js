import logger from "../utils/logger.js";

/**
 * @module cleanupExpiredLocks
 * @description [L-5] Cron job untuk membersihkan PIN verification lock yang
 * sudah expired di tabel signature.
 *
 * Saat user salah PIN >= 3x, signature di-lock 30 menit (`lockedUntil`).
 * Setelah `lockedUntil` lewat, user bisa retry lagi tanpa cron — VerificationService
 * sudah cek `lockedUntil < now()`.
 *
 * Cron ini melengkapi dengan **reset proaktif** `retryCount` & `lockedUntil`
 * setelah lock expired:
 * - Mencegah retryCount stuck di 3 walaupun lockedUntil sudah expired
 *   (yang bisa membuat user yang salah PIN sekali lagi langsung lock 30 menit
 *   lagi tanpa kesempatan baru).
 * - Membersihkan data lock yang tidak relevan untuk audit / monitoring.
 *
 * [BE-8] Sebelumnya jalan setiap 5 menit (288× sehari × 3 updateMany = 864
 *   query/hari) tanpa pengecekan apakah ada lock yang expired. Sekarang:
 *   - Interval naik ke 30 menit (cukup karena lock TTL juga 30 menit; user
 *     max tertahan 60 menit walau cron miss 1 cycle).
 *   - Skip-if-empty: cek `findFirst` dulu — kalau tidak ada lock expired,
 *     skip `updateMany` per tipe.
 *   - Net: 864 query/hari → 144 query/hari worst case, ~30 query/hari
 *     ketika sebagian besar tidak ada lock active.
 *
 * Jalan setiap 30 menit (di-config di src/cron/index.js).
 *
 * NOTE: Untuk fitur "Live Locking" (kunci dokumen saat user buka — belum
 * diimplementasikan, lihat docs/group-permission-roadmap.md), nantinya akan
 * dibuat tabel/field terpisah dan cron extension di sini.
 */

/**
 * @param {import('@prisma/client').PrismaClient} prisma
 * @returns {Promise<{personal: number, group: number, package: number}>}
 *   Jumlah row yang ter-reset per tipe.
 */
export async function cleanupExpiredLocks(prisma) {
  const now = new Date();
  const summary = { personal: 0, group: 0, package: 0 };

  const filterLocked = { lockedUntil: { not: null, lt: now } };
  const resetData = { lockedUntil: null, retryCount: 0 };

  try {
    // [BE-8] Skip-if-empty pattern: cek `findFirst` dulu sebelum `updateMany`.
    // Cek 3 tipe paralel — kalau semua kosong, total cuma 3 query (light).
    const [hasPersonal, hasGroup, hasPackage] = await Promise.all([
      prisma.signaturePersonal.findFirst({ where: filterLocked, select: { id: true } }),
      prisma.signatureGroup.findFirst({ where: filterLocked, select: { id: true } }),
      prisma.packageSignature.findFirst({ where: filterLocked, select: { id: true } }),
    ]);

    // Jalankan updateMany hanya untuk tipe yang punya expired lock
    const tasks = [];
    if (hasPersonal) {
      tasks.push(
        prisma.signaturePersonal.updateMany({ where: filterLocked, data: resetData })
          .then((res) => { summary.personal = res.count; })
      );
    }
    if (hasGroup) {
      tasks.push(
        prisma.signatureGroup.updateMany({ where: filterLocked, data: resetData })
          .then((res) => { summary.group = res.count; })
      );
    }
    if (hasPackage) {
      tasks.push(
        prisma.packageSignature.updateMany({ where: filterLocked, data: resetData })
          .then((res) => { summary.package = res.count; })
      );
    }

    if (tasks.length === 0) {
      // Idle cycle — tidak ada lock expired, log silent supaya tidak spam
      return summary;
    }

    await Promise.all(tasks);

    const total = summary.personal + summary.group + summary.package;
    if (total > 0) {
      logger.info(
        `[Cleanup-Locks] Reset ${total} expired locks (personal=${summary.personal}, group=${summary.group}, package=${summary.package}).`
      );
    }
  } catch (err) {
    logger.error(`[Cleanup-Locks] Error saat cleanup: ${err.message}`);
  }

  return summary;
}
