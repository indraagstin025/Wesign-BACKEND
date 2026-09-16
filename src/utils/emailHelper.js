/**
 * @file emailHelper.js
 * @description Utilitas terpusat untuk validasi dan normalisasi email di seluruh boundary sistem.
 */

import CommonError from "../errors/CommonError.js";

/**
 * Standard RFC 5322 regex untuk validasi format email.
 * Memastikan tidak ada spasi di bagian lokal maupun domain, memiliki domain TLD yang valid.
 */
const EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

/**
 * Memvalidasi format email dan mengembalikan versi yang sudah dinormalisasi (lowercase & trim).
 *
 * @param {string|null|undefined} email - Alamat email yang akan dinormalisasi
 * @param {object} [options] - Opsi konfigurasi
 * @param {boolean} [options.required=true] - Jika false dan email null/undefined/kosong, kembalikan null
 * @param {string} [options.fieldName="Email"] - Nama field untuk pesan error
 * @returns {string|null} Email yang sudah dinormalisasi
 * @throws {CommonError} Jika format atau tipe email tidak valid
 */
export function normalizeEmail(email, { required = true, fieldName = "Email" } = {}) {
  if (email === undefined || email === null || email === "") {
    if (!required) return null;
    throw CommonError.BadRequest(`${fieldName} wajib diisi.`);
  }

  if (typeof email !== "string") {
    throw CommonError.BadRequest(`${fieldName} harus berupa teks string.`);
  }

  const trimmed = email.trim();
  if (trimmed === "") {
    if (!required) return null;
    throw CommonError.BadRequest(`${fieldName} tidak boleh hanya berisi spasi kosong.`);
  }

  // Email tidak boleh melebihi batas standar RFC 5321 (254 karakter)
  if (trimmed.length > 254) {
    throw CommonError.BadRequest(`${fieldName} tidak boleh melebihi 254 karakter.`);
  }

  // Memastikan tidak ada karakter spasi internal di bagian manapun
  if (/\s/.test(trimmed)) {
    throw CommonError.BadRequest(`Format ${fieldName.toLowerCase()} tidak valid (tidak boleh mengandung spasi).`);
  }

  // Validasi format email komprehensif
  if (!EMAIL_REGEX.test(trimmed)) {
    throw CommonError.BadRequest(`Format ${fieldName.toLowerCase()} tidak valid.`);
  }

  return trimmed.toLowerCase();
}

export default { normalizeEmail };
