import yazl from "yazl";
import sanitize from "sanitize-filename";
import CommonError from "../../errors/CommonError.js";
import logger from "../../utils/logger.js";

const MAX_BASE_NAME_LENGTH = 80;

/**
 * Nama file aman (anti Zip-Slip): tanpa path separator, tanpa karakter kontrol,
 * panjang dibatasi, dan bukan nama kosong.
 */
export function safeArchiveName(raw, fallback = "dokumen") {
  const withoutExt = String(raw || "").replace(/\.pdf$/i, "");
  const cleaned = sanitize(withoutExt, { replacement: "_" })
    .replace(/\.{2,}/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_BASE_NAME_LENGTH);
  return cleaned || fallback;
}

/**
 * Use case unduh paket sebagai ZIP (on-demand streaming, mode Store).
 * Tidak menyimpan ZIP di storage sehingga tanpa biaya B2 tambahan.
 */
export class PackageArchiveUseCases {
  constructor({ fileStorage, getPackageDetails } = {}) {
    if (!fileStorage || !getPackageDetails) {
      throw CommonError.InternalServerError(
        "PackageArchiveUseCases: fileStorage dan getPackageDetails wajib diberikan.",
      );
    }
    this.fileStorage = fileStorage;
    this._getPackageDetails = getPackageDetails;
  }

  /**
   * Validasi kepemilikan + status, lalu susun daftar entry ZIP berurutan.
   * @returns {Promise<{ zipName: string, entries: Array<{name: string, key: string}> }>}
   */
  async prepareArchive(packageId, userId) {
    const pkg = await this._getPackageDetails(packageId, userId);

    if (String(pkg.status || "").toLowerCase() !== "completed") {
      throw CommonError.Conflict("Paket belum selesai ditandatangani, ZIP belum dapat diunduh.");
    }

    const entries = [];
    const usedNames = new Set();
    const uniqueName = (base, suffix, folder = "") => {
      let candidate = `${folder}${base}${suffix}.pdf`;
      let n = 2;
      while (usedNames.has(candidate.toLowerCase())) {
        candidate = `${folder}${base}_${n}${suffix}.pdf`;
        n += 1;
      }
      usedNames.add(candidate.toLowerCase());
      return candidate;
    };

    const docs = [...(pkg.documents || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
    docs.forEach((packageDoc, index) => {
      const version = packageDoc.docVersion;
      const document = version?.document;
      if (!version?.url || document?.deletedAt) return;

      const prefix = String(index + 1).padStart(2, "0");
      const base = `${prefix}_${safeArchiveName(document?.title, `dokumen-${prefix}`)}`;

      entries.push({ name: uniqueName(base, ""), key: version.url });
      if (version.auditTrailUrl) {
        entries.push({
          name: uniqueName(base, "_AuditTrail", "audit-trails/"),
          key: version.auditTrailUrl,
        });
      }
    });

    if (entries.length === 0) {
      throw CommonError.NotFound("Tidak ada dokumen yang dapat diunduh pada paket ini.");
    }

    return {
      zipName: `${safeArchiveName(pkg.title, "paket-wesign")}.zip`,
      entries,
    };
  }

  /**
   * Stream ZIP ke writable (Express response). Download B2 satu per satu agar RAM stabil.
   * Mengembalikan promise yang selesai setelah ZIP selesai ditulis.
   */
  async streamArchive(entries, output) {
    const zip = new yazl.ZipFile();
    const finished = new Promise((resolve, reject) => {
      zip.outputStream.on("error", reject);
      output.on("error", reject);
      output.on("close", resolve);
      output.on("finish", resolve);
    });
    zip.outputStream.pipe(output);

    try {
      for (const entry of entries) {
        const buffer = await this.fileStorage.downloadFileAsBuffer(entry.key);
        zip.addBuffer(buffer, entry.name, { compress: false });
      }
      zip.end();
    } catch (err) {
      logger.error(`[PackageArchive] Gagal membangun ZIP: ${err.message}`);
      output.destroy(err);
      throw err;
    }

    await finished;
  }
}

export default PackageArchiveUseCases;
