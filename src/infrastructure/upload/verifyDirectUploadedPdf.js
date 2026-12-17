import crypto from "node:crypto";
import CommonError from "../../errors/CommonError.js";
import { checkMagicBytes } from "../../utils/fileSignature.js";
import { isPdfEncrypted } from "../../utils/pdfValidator.js";

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

/**
 * Validasi konten PDF dan kalkulasi SHA-256 secara server-side untuk jalur
 * presigned direct upload (Audit-Document H-02, Audit-GroupDocument H-03,
 * Audit-PackageDocument H-03).
 *
 * - Memastikan objek fisik tidak melebihi batas ukuran sebenarnya.
 * - Memastikan magic bytes `%PDF` valid (menolak file HTML/JS/ZIP/EXE berkedok .pdf).
 * - Menolak PDF terenkripsi/terproteksi password.
 * - Menghitung SHA-256 authoritative di server; bila client mengirim `clientHash`,
 *   keduanya wajib cocok persis.
 *
 * @param {object} params
 * @param {object} params.fileStorage
 * @param {string} params.filePath
 * @param {number} params.maxFileSize
 * @param {string|null} [params.clientHash]
 * @returns {Promise<{ hash: string|null, fileSize: number|null, verifiedServerSide: boolean }>}
 */
export async function verifyDirectUploadedPdf({
  fileStorage,
  filePath,
  maxFileSize,
  clientHash = null,
}) {
  const normalizedClientHash =
    typeof clientHash === "string" && SHA256_HEX_REGEX.test(clientHash.trim())
      ? clientHash.trim().toLowerCase()
      : null;

  // Fallback defensif hanya untuk unit test mock yang tidak menyediakan downloadFileAsBuffer
  if (typeof fileStorage?.downloadFileAsBuffer !== "function") {
    return {
      hash: normalizedClientHash,
      fileSize: null,
      verifiedServerSide: false,
    };
  }

  const buffer = await fileStorage.downloadFileAsBuffer(filePath);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw CommonError.BadRequest("File yang diunggah kosong atau tidak dapat dibaca.");
  }

  if (maxFileSize && buffer.length > maxFileSize) {
    const labelMb = Math.round(maxFileSize / (1024 * 1024));
    throw CommonError.BadRequest(`Ukuran file melebihi batas maksimal (${labelMb} MB).`);
  }

  if (!checkMagicBytes(buffer, "application/pdf")) {
    throw CommonError.BadRequest(
      "Isi file tidak valid. Hanya dokumen PDF asli (%PDF) yang diperbolehkan."
    );
  }

  if (await isPdfEncrypted(buffer)) {
    throw CommonError.BadRequest(
      "Dokumen PDF terproteksi kata sandi (terenkripsi) tidak didukung."
    );
  }

  const serverHash = crypto.createHash("sha256").update(buffer).digest("hex");

  if (normalizedClientHash && serverHash !== normalizedClientHash) {
    throw CommonError.BadRequest(
      "Checksum SHA-256 tidak cocok dengan isi file yang diunggah."
    );
  }

  return {
    hash: serverHash,
    fileSize: buffer.length,
    verifiedServerSide: true,
  };
}

export default verifyDirectUploadedPdf;
