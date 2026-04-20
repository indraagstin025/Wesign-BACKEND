/**
 * @file validationUtils.js
 * @description Utilitas pusat untuk validasi data lintas service dan controller.
 */

import AuthError from "../errors/AuthError.js";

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
