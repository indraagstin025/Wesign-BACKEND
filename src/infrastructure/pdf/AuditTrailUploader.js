import crypto from "node:crypto";
import logger from "../../utils/logger.js";

/**
 * @file AuditTrailUploader.js
 * @description [L-2] Helper terpusat untuk upload audit trail PDF terpisah ke storage.
 *
 * Sebelumnya logic ini diduplikasi di 3 service:
 *   - `signatureService.addPersonalSignature` (audit trail mode separate)
 *   - `packageService._signSinglePackageItem` (audit trail per dokumen)
 *   - `groupDocumentUseCases.finalizeGroupDocument` (audit trail group)
 *
 * Centralize agar:
 *   - Path naming consistent (`audit-trails/<userId>/<random>.pdf`).
 *   - Error handling consistent (best-effort, log warning, return null bila gagal).
 *   - Mudah di-test / mock di unit test.
 */
export class AuditTrailUploader {
  /**
   * @param {object} fileStorage - File storage interface (Backblaze/Supabase).
   *   Wajib expose `uploadFile(path, buffer, contentType): Promise<string>`.
   */
  constructor(fileStorage) {
    if (!fileStorage) {
      throw new Error("AuditTrailUploader: fileStorage wajib disediakan.");
    }
    this.fileStorage = fileStorage;
  }

  /**
   * Upload audit trail PDF ke storage. Best-effort: bila gagal, log warning
   * dan return null. Tidak melempar exception agar flow signing utama tidak
   * terganggu hanya karena audit trail upload error.
   *
   * @param {string} userId - ID user (untuk grouping path di storage).
   * @param {Buffer|null|undefined} buffer - Audit trail PDF buffer.
   * @param {object} [options]
   * @param {string} [options.storageKey] - Key deterministic untuk upload.
   *   Bila disediakan (misalnya dari signing job worker dengan
   *   `audit-trails/{userId}/jobs/{jobId}/{documentId}.pdf`), key ini
   *   dipakai apa adanya supaya retry safe (overwrite file yang sama,
   *   bukan membuat orphan baru). Bila tidak diisi, fallback ke key acak
   *   lama.
   * @returns {Promise<string|null>} Storage path bila sukses, null bila gagal/buffer kosong.
   */
  async upload(userId, buffer, { storageKey } = {}) {
    if (!buffer) return null;

    const auditPath = storageKey
      || `audit-trails/${userId}/${crypto.randomBytes(16).toString("hex")}.pdf`;
    try {
      await this.fileStorage.uploadFile(auditPath, buffer, "application/pdf");
      return auditPath;
    } catch (err) {
      logger.warn(`[AuditTrailUploader] Gagal upload audit trail: ${err.message}`);
      return null;
    }
  }
}
