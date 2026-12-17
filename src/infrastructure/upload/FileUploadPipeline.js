import path from "node:path";
import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { isPdfEncrypted, isPdfImageOnly } from "../../utils/pdfValidator.js";
import { checkMagicBytes } from "../../utils/fileSignature.js";
import { Hasher } from "../hashing/Hasher.js";
import { get, set } from "../../lib/cache.js";
import logger from "../../utils/logger.js";

/**
 * [BE-6] PDF validation cache.
 *
 * `isPdfEncrypted` (pakai pdf-lib) + `isPdfImageOnly` (pakai pdfjs)
 * masing-masing parse ulang buffer = ~150-300ms total per upload.
 *
 * File yang sama (hash sama) selalu menghasilkan hasil validasi yang sama —
 * idempotent. Jadi cache hash → 'valid' setelah passes, supaya re-upload
 * dokumen sama (mis. user upload, hapus, upload lagi) skip parsing.
 *
 * Kita TIDAK cache hasil 'invalid' karena response error sudah cepat (throw
 * langsung, no parsing needed) dan cache invalid berisiko stuck saat false
 * positive (mis. update library pdf-lib bisa ubah behavior).
 *
 * Key pattern: `pdf:validated:{hash}` → "valid" (string).
 * TTL: 24 jam — cukup lama untuk cover frequent re-upload, cukup pendek
 *   untuk auto-recover bila perlu invalidate manual.
 */
const PDF_VALIDATION_TTL_SECONDS = 24 * 60 * 60;
const pdfValidationCacheKey = (hash) => `pdf:validated:${hash}`;

export class FileUploadPipeline {
  constructor({
    fileStorage,
    hasher = new Hasher(),
    maxFileSize = DOCUMENT_LIMITS.MAX_FILE_SIZE,
    pdfValidator = { isPdfEncrypted, isPdfImageOnly },
  }) {
    this.fileStorage = fileStorage;
    this.hasher = hasher;
    this.maxFileSize = maxFileSize;
    this.pdfValidator = pdfValidator;
  }

  /**
   * Validasi PDF (encrypted/image-only) dengan optional cache by hash.
   *
   * [BE-6] Bila hash diberikan dan sudah pernah validated → skip parsing.
   *   Cache miss → run validate normal lalu cache hash sebagai 'valid'.
   *
   * @param {{ buffer: Buffer, mimetype: string, size: number }} file
   * @param {string|null} [hashHex] - Optional SHA-256 hex digest. Bila tidak
   *   diberikan, validate selalu jalan (no cache).
   */
  async validate(file, hashHex = null) {
    if (!file || !file.buffer || file.size === 0) {
      throw CommonError.BadRequest("File dokumen tidak valid atau kosong.");
    }
    if (file.mimetype !== "application/pdf") {
      throw CommonError.BadRequest("Hanya file PDF yang diperbolehkan.");
    }
    // [P1-10] Magic bytes validation: pastikan isi file benar-benar PDF,
    // bukan file lain yang Content-Type header-nya di-spoof.
    if (!checkMagicBytes(file.buffer, "application/pdf")) {
      throw CommonError.BadRequest(
        "Konten file tidak sesuai format PDF. Kemungkinan file telah dimanipulasi."
      );
    }

    // Cache hit → skip ~150-300ms pdf parse
    if (hashHex) {
      const cached = await get(pdfValidationCacheKey(hashHex));
      if (cached === "valid") {
        return;
      }
    }

    try {
      if (await this.pdfValidator.isPdfEncrypted(file.buffer)) {
        throw DocumentError.EncryptedFileNotAllowed("File PDF terproteksi password tidak diperbolehkan.");
      }
      if (await this.pdfValidator.isPdfImageOnly(file.buffer)) {
        throw CommonError.BadRequest("PDF hasil scan (Hanya Gambar) ditolak. Butuh Digital PDF.");
      }
    } catch (error) {
      if (error instanceof DocumentError || error.status) throw error;
      // [P1-11] Jangan leak internal error message ke client.
      // Log asli untuk debugging server-side, return generic message.
      logger.error(`[FileUploadPipeline] PDF validation error: ${error?.message || error}`);
      throw CommonError.BadRequest("Gagal memvalidasi konten PDF.");
    }

    // Validasi pass → simpan hash di cache supaya re-upload skip parsing.
    // Best-effort: bila set() gagal (Redis down), tidak break flow.
    if (hashHex) {
      await set(pdfValidationCacheKey(hashHex), "valid", PDF_VALIDATION_TTL_SECONDS);
    }
  }

  async upload(userId, file) {
    if (!file || !file.buffer || file.size === 0) {
      throw CommonError.BadRequest("File dokumen tidak valid atau kosong.");
    }
    if (file.size > this.maxFileSize) {
      const labelMb = Math.round(this.maxFileSize / (1024 * 1024));
      throw CommonError.BadRequest(`Ukuran file melebihi batas (${labelMb} MB).`);
    }

    // [BE-6] Hitung hash dulu supaya bisa pakai sebagai cache key di validate.
    //   Hashing ringan (~10-30ms untuk file 1-10MB), pdf parsing sebelumnya
    //   ~150-300ms — net positive bila cache hit.
    const hash = this.hasher.sha256Hex(file.buffer);

    await this.validate(file, hash);

    // [P1-12] Sanitize userId sebelum digunakan sebagai path component.
    const sanitizedUserId = path.basename(String(userId));
    const filePath = await this.fileStorage.uploadDocument(file, sanitizedUserId);

    return { hash, filePath };
  }
}
