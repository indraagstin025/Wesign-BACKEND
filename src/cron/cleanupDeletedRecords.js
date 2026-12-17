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
import logger from "../utils/logger.js";

/**
 * Hitung batas retensi: record dengan deletedAt sebelum tanggal ini dianggap expired.
 * @returns {Date}
 */
function getCutoffDate() {
  return new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * Hapus file version + audit trail dari storage (best-effort).
 * [M-10] Sebelumnya hanya hapus version.url; auditTrailUrl orphan di Backblaze.
 *
 * @param {Array<{versions: Array<{url: string|null, auditTrailUrl: string|null}>}>} expiredDocs
 * @param {object} fileStorage
 * @returns {Promise<number>} jumlah file yang berhasil dihapus
 */
async function deleteDocumentVersionFiles(expiredDocs, fileStorage) {
  let filesDeleted = 0;
  for (const doc of expiredDocs) {
    for (const version of doc.versions) {
      for (const filePath of [version.url, version.auditTrailUrl]) {
        if (!filePath) continue;
        try {
          await fileStorage.deleteFile(filePath);
          filesDeleted++;
        } catch (err) {
          logger.warn(`[Cleanup] Gagal hapus file ${filePath}: ${err.message}`);
        }
      }
    }
  }
  return filesDeleted;
}

/**
 * Cleanup dokumen expired: hapus file storage lalu hard delete row.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {object} fileStorage
 * @param {Date} cutoffDate
 * @returns {Promise<{documents: number, files: number}>}
 */
async function cleanupExpiredDocuments(prisma, fileStorage, cutoffDate) {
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
      logger.info("[Cleanup] Tidak ada dokumen expired di trash.");
      return { documents: 0, files: 0 };
    }

    const files = await deleteDocumentVersionFiles(expiredDocs, fileStorage);

    // Hard delete dokumen via raw query (bypass extension)
    const docIds = expiredDocs.map((d) => d.id);
    await prisma.$executeRaw`
      DELETE FROM "public"."documents"
      WHERE "id" = ANY(${docIds}::uuid[])
    `;
    logger.info(
      `[Cleanup] Hard deleted ${expiredDocs.length} dokumen (${files} files) yang expired > ${RETENTION_DAYS} hari.`
    );
    return { documents: expiredDocs.length, files };
  } catch (err) {
    logger.error(`[Cleanup] Error saat cleanup dokumen: ${err.message}`);
    return { documents: 0, files: 0 };
  }
}

/**
 * Cleanup paket expired: hard delete row.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {Date} cutoffDate
 * @returns {Promise<number>} jumlah paket yang dihapus
 */
async function cleanupExpiredPackages(prisma, cutoffDate) {
  try {
    // Bypass extension dengan raw query agar select kolom deleted_at terjamin.
    const expiredPackages = await prisma.$queryRaw`
      SELECT "id" FROM "public"."signing_packages"
      WHERE "deleted_at" IS NOT NULL AND "deleted_at" < ${cutoffDate}
    `;

    if (expiredPackages.length === 0) {
      logger.info("[Cleanup] Tidak ada paket expired di trash.");
      return 0;
    }

    const pkgIds = expiredPackages.map((p) => p.id);
    await prisma.$executeRaw`
      DELETE FROM "public"."signing_packages"
      WHERE "id" = ANY(${pkgIds}::uuid[])
    `;
    logger.info(
      `[Cleanup] Hard deleted ${expiredPackages.length} paket yang expired > ${RETENTION_DAYS} hari.`
    );
    return expiredPackages.length;
  } catch (err) {
    logger.error(`[Cleanup] Error saat cleanup paket: ${err.message}`);
    return 0;
  }
}

/**
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {object} fileStorage - Instance FileStorage untuk hapus file dari cloud
 */
export async function cleanupDeletedRecords(prisma, fileStorage) {
  const cutoffDate = getCutoffDate();

  const docs = await cleanupExpiredDocuments(prisma, fileStorage, cutoffDate);
  const packages = await cleanupExpiredPackages(prisma, cutoffDate);

  return {
    deleted: docs.documents,
    filesDeleted: docs.files,
    packagesDeleted: packages,
  };
}
