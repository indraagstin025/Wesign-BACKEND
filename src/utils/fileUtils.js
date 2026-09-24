import path from "node:path";
import CommonError from "../errors/CommonError.js";

/**
 * Memvalidasi apakah path file aman dan benar-benar berada di direktori dokumen milik user.
 * Mencegah Directory Traversal (mis. "..", "\", encoded traversal).
 *
 * @param {string} filePath
 * @param {string} userId
 * @throws {CommonError} BadRequest jika path kosong / bukan string, Forbidden jika path traversal terdeteksi.
 */
export const assertSafeUserDocumentPath = (filePath, userId) => {
  if (!userId) {
    throw CommonError.BadRequest("userId wajib diisi untuk validasi path.");
  }
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw CommonError.BadRequest("Field 'filePath' wajib diisi.");
  }
  const safeRoot = `documents/${userId}/`;
  const normalized = path.posix.normalize(filePath);

  const isInvalid =
    filePath.includes("..") ||
    filePath.includes("\\") ||
    !normalized.startsWith(safeRoot) ||
    normalized.includes("..");

  if (isInvalid) {
    throw CommonError.Forbidden("Akses path dokumen tidak valid.");
  }
};

/**
 * Membersihkan nama file dari karakter yang tidak aman untuk sistem file atau download.
 * 
 * @param {string} title - Judul dokumen asli.
 * @param {string} extension - Ekstensi file (default: .pdf).
 * @returns {string} Nama file yang sudah disanitasi.
 */
export const sanitizeFilename = (title, extension = ".pdf") => {
  if (!title) return `document_${Date.now()}${extension}`;
  
  const sanitizedTitle = title
    .replace(/\.pdf$/i, "") // Hapus ekstensi jika ada
    .replace(/[\s/\\?%*:|"<>]/g, "_") // Ganti karakter bahaya dengan underscore
    .trim();
    
  return `${sanitizedTitle}${extension}`;
};

/**
 * Helper untuk mendapatkan versi string dari ukuran file (Human Readable).
 * @param {number} bytes 
 */
export const formatBytes = (bytes) => {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Number.parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
};
