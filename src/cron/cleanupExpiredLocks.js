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
 * Jalan setiap 5 menit (light query, idempotent).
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

  const baseFilter = {
    where: { lockedUntil: { not: null, lt: now } },
    data: { lockedUntil: null, retryCount: 0 },
  };

  try {
    const [personal, group, pkg] = await Promise.all([
      prisma.signaturePersonal.updateMany(baseFilter),
      prisma.signatureGroup.updateMany(baseFilter),
      prisma.packageSignature.updateMany(baseFilter),
    ]);

    summary.personal = personal.count;
    summary.group = group.count;
    summary.package = pkg.count;

    const total = summary.personal + summary.group + summary.package;
    if (total > 0) {
      console.log(
        `[Cleanup-Locks] Reset ${total} expired locks (personal=${summary.personal}, group=${summary.group}, package=${summary.package}).`
      );
    }
  } catch (err) {
    console.error("[Cleanup-Locks] Error saat cleanup:", err.message);
  }

  return summary;
}
