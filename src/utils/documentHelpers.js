/**
 * @file documentHelpers.js
 * @description Helper umum untuk sanitasi dan validasi entitas dokumen.
 */
import CommonError from "../errors/CommonError.js";

/**
 * Memvalidasi dan menormalkan judul dokumen (trimming & non-empty check).
 *
 * @param {string} title
 * @returns {string} Judul yang sudah dibersihkan.
 * @throws {CommonError} BadRequest jika judul tidak valid atau kosong.
 */
export const normalizeDocumentTitle = (title) => {
  if (!title || typeof title !== "string") {
    throw CommonError.BadRequest("Judul dokumen wajib diisi.");
  }
  const trimmed = title.trim();
  if (!trimmed) {
    throw CommonError.BadRequest("Judul dokumen wajib diisi.");
  }
  return trimmed;
};

export default {
  normalizeDocumentTitle,
};
