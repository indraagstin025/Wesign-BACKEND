/**
 * @module cleanupDeletedRecords
 * @description Cron job untuk menghapus secara permanen entitas (Document &
 * SigningPackage) yang sudah di-soft-delete lebih dari RETENTION_DAYS hari.
 *
 * Jalan setiap hari jam 02:00 (dikonfigurasi di src/cron/index.js).
 *
 * Flow:
 * 1. Cari dokumen dengan deletedAt < (now - 30 hari) → hapus file → hard delete
 * 2. Cari paket dengan deletedAt < (now - 30 hari) → hard delete
 *    (dokumen turunan paket sudah ikut ter-soft-delete saat paket dihapus,
 *     dan akan ikut ter-cleanup di step 1 bila sudah expired)
 */

const RETENTION_DAYS = 30;

/**
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {object} fileStorage - Instance FileStorage untuk hapus file dari cloud
 */
export async function cleanupDeletedRecords(prisma, fileStorage) {
  const cutoffDate = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const summary = { documents: 0, files: 0, packages: 0 };

  // ── 1. Cleanup dokumen expired ────────────────────────────────────────
  try {
    const expiredDocs = await prisma.document.findMany({
      where: {
        deletedAt: { not: null, lt: cutoffDate },
      },
      include: {
        versions: { select: { url: true, auditTrailUrl: true } },
      },
    });

    if (expiredDocs.length === 0) {
      console.log("[Cleanup] Tidak ada dokumen expired di trash.");
    } else {
      // Hapus file dari storage (best-effort) — termasuk audit trail PDF terpisah.
      // [M-10] Sebelumnya hanya hapus version.url; auditTrailUrl orphan di Backblaze.
      for (const doc of expiredDocs) {
        for (const version of doc.versions) {
          for (const filePath of [version.url, version.auditTrailUrl]) {
            if (!filePath) continue;
            try {
              await fileStorage.deleteFile(filePath);
              summary.files++;
            } catch (err) {
              console.warn(`[Cleanup] Gagal hapus file ${filePath}:`, err.message);
            }
          }
        }
      }

      // Hard delete dokumen via raw query (bypass extension)
      const docIds = expiredDocs.map((d) => d.id);
      await prisma.$executeRaw`
        DELETE FROM "public"."documents"
        WHERE "id" = ANY(${docIds}::uuid[])
      `;
      summary.documents = expiredDocs.length;
      console.log(
        `[Cleanup] Hard deleted ${expiredDocs.length} dokumen (${summary.files} files) yang expired > ${RETENTION_DAYS} hari.`
      );
    }
  } catch (err) {
    console.error("[Cleanup] Error saat cleanup dokumen:", err.message);
  }

  // ── 2. Cleanup paket expired ──────────────────────────────────────────
  try {
    // Bypass extension dengan raw query agar select kolom deleted_at terjamin.
    const expiredPackages = await prisma.$queryRaw`
      SELECT "id" FROM "public"."signing_packages"
      WHERE "deleted_at" IS NOT NULL AND "deleted_at" < ${cutoffDate}
    `;

    if (expiredPackages.length === 0) {
      console.log("[Cleanup] Tidak ada paket expired di trash.");
    } else {
      const pkgIds = expiredPackages.map((p) => p.id);
      await prisma.$executeRaw`
        DELETE FROM "public"."signing_packages"
        WHERE "id" = ANY(${pkgIds}::uuid[])
      `;
      summary.packages = expiredPackages.length;
      console.log(
        `[Cleanup] Hard deleted ${expiredPackages.length} paket yang expired > ${RETENTION_DAYS} hari.`
      );
    }
  } catch (err) {
    console.error("[Cleanup] Error saat cleanup paket:", err.message);
  }

  return {
    deleted: summary.documents,
    filesDeleted: summary.files,
    packagesDeleted: summary.packages,
  };
}
