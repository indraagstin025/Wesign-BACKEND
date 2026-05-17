/**
 * @file validationUtils.js
 * @description Utilitas pusat untuk validasi data lintas service dan controller.
 */

import AuthError from "../errors/AuthError.js";
import CommonError from "../errors/CommonError.js";
import GroupError from "../errors/GroupError.js";
import { DOCUMENT_PAGINATION } from "../config/constants.js";

/**
 * [FIX #63] Regex format UUID v1-v5 (RFC 4122). Dokumen & versi
 * dokumen di-schema sebagai UUID; controller harus menolak format
 * non-UUID di parameter URL agar tidak menyentuh DB.
 */
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Memastikan nilai berformat UUID. Bila bukan, lempar `CommonError.BadRequest`
 * dengan pesan yang menyebut nama field.
 *
 * @param {string|undefined|null} value
 * @param {string} fieldName
 * @throws {CommonError}
 */
export const assertUuid = (value, fieldName = "id") => {
  if (typeof value !== "string" || !UUID_REGEX.test(value)) {
    throw CommonError.BadRequest(`Format '${fieldName}' tidak valid.`);
  }
};

/**
 * [FIX #58] Parse & sanitasi `page`/`limit` dari query string.
 * - `page`: clamp >= 1
 * - `limit`: clamp 1..MAX_LIMIT (default 10)
 * - Input non-angka/negative -> default
 *
 * @param {{ page?: any, limit?: any }} query
 * @returns {{ page: number, limit: number }}
 */
export const parsePagination = (query = {}) => {
  const rawPage = parseInt(query.page, 10);
  const rawLimit = parseInt(query.limit, 10);

  const page =
    Number.isFinite(rawPage) && rawPage > 0 ? rawPage : DOCUMENT_PAGINATION.DEFAULT_PAGE;
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, DOCUMENT_PAGINATION.MAX_LIMIT)
      : DOCUMENT_PAGINATION.DEFAULT_LIMIT;

  return { page, limit };
};

/**
 * Memvalidasi & meng-konversi groupId dari URL parameter (string) ke integer.
 * Dipakai bersama oleh controller Group & GroupDocument agar konsisten (DRY).
 *
 * @param {string} idParam - Nilai dari `req.params.groupId`.
 * @returns {number} groupId dalam bentuk integer.
 * @throws {GroupError.BadRequest} Bila bukan integer valid.
 */
export const parseGroupId = (idParam) => {
  const groupId = parseInt(idParam, 10);
  if (Number.isNaN(groupId)) {
    throw GroupError.BadRequest("Format ID Grup tidak valid. Harap gunakan Angka.");
  }
  return groupId;
};

/**
 * Aman parse JSON dari string (mis. payload multipart yang menggabungkan array sebagai string).
 * Throw GroupError.BadRequest dengan pesan ramah bila malformed.
 *
 * @param {string|any} value - Nilai yang ingin diparse. Bila bukan string, dikembalikan apa adanya.
 * @param {string} fieldName - Nama field untuk pesan error.
 * @returns {any} Hasil parse.
 */
export const safeJsonParse = (value, fieldName = "data") => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw GroupError.BadRequest(`Format ${fieldName} tidak valid. Harus JSON yang benar.`);
  }
};

/**
 * Memvalidasi bahwa nilai bertipe finite number (atau bisa diparse menjadi finite number).
 *
 * @param {any} value
 * @param {string} fieldName
 * @param {{ min?: number, max?: number, optional?: boolean }} [opts]
 * @returns {number|undefined}
 */
export const validateFiniteNumber = (value, fieldName, opts = {}) => {
  if (value === undefined || value === null || value === "") {
    if (opts.optional) return undefined;
    throw GroupError.BadRequest(`Field '${fieldName}' wajib diisi.`);
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    throw GroupError.BadRequest(`Field '${fieldName}' harus berupa angka.`);
  }
  if (opts.min !== undefined && num < opts.min) {
    throw GroupError.BadRequest(`Field '${fieldName}' minimal ${opts.min}.`);
  }
  if (opts.max !== undefined && num > opts.max) {
    throw GroupError.BadRequest(`Field '${fieldName}' maksimal ${opts.max}.`);
  }
  return num;
};

/**
 * Memvalidasi kekuatan password berdasarkan kebijakan keamanan standar.
 * Kebijakan: Minimal 8 karakter, 1 angka, 1 huruf kapital, 1 huruf kecil.
 * 
 * @param {string} password - Password yang akan divalidasi.
 * @throws {AuthError} Jika password tidak memenuhi kriteria.
 * @returns {void}
 */
export const validatePasswordStrength = (password) => {
  if (!password || password.length < 8) {
    throw AuthError.PasswordTooWeak("Password minimal 8 karakter.");
  }
  if (password.length > 128) {
    throw AuthError.PasswordTooWeak("Password maksimal 128 karakter.");
  }
  if (!/[0-9]/.test(password)) {
    throw AuthError.PasswordTooWeak("Password harus mengandung minimal satu angka.");
  }
  if (!/[A-Z]/.test(password)) {
    throw AuthError.PasswordTooWeak("Password harus mengandung minimal satu huruf kapital.");
  }
  if (!/[a-z]/.test(password)) {
    throw AuthError.PasswordTooWeak("Password harus mengandung minimal satu huruf kecil.");
  }
};
