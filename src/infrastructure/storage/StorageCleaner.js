import path from "node:path";
import logger from "../../utils/logger.js";

// [P1-07 FIX] Path traversal prevention: hanya izinkan delete di dalam allowed prefixes.
const ALLOWED_PREFIXES = [
  "signed-documents/",
  "documents/",
  "images/",
  "temp/",
];

function isPathSafe(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0) return false;
  // Normalize untuk collapse ../ dan ./ sequences
  const normalized = path.posix.normalize(filePath);
  // Tolak jika masih mengandung traversal setelah normalisasi
  if (normalized.includes("..")) return false;
  // Tolak absolute paths
  if (normalized.startsWith("/")) return false;
  // Pastikan berada di dalam salah satu prefix yang diizinkan
  return ALLOWED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export class StorageCleaner {
  constructor({ fileStorage }) {
    this.fileStorage = fileStorage;
  }

  async safeDelete(filePath) {
    if (!filePath) return false;

    // [P1-07 FIX] Validasi path sebelum delete untuk mencegah path traversal
    if (!isPathSafe(filePath)) {
      logger.warn(`[Security] Blocked unsafe delete path: ${filePath}`);
      return false;
    }

    try {
      await this.fileStorage.deleteFile(filePath);
      return true; // [P1-08 FIX] Return boolean agar caller tahu status delete
    } catch (e) {
      logger.warn(`[Warning] Gagal cleanup file storage ${filePath}: ${e.message}`);
      return false;
    }
  }
}
