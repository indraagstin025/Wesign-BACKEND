import { body } from "express-validator";
import { validatePasswordStrength } from "../utils/validationUtils.js";

/**
 * Validasi untuk registrasi user baru.
 */
const registerValidation = [
  body("email").trim().toLowerCase().isEmail().withMessage("Format email tidak valid"),
  body("name").notEmpty().withMessage("Nama tidak boleh kosong"),
  body("password").custom((value) => {
    // Menggunakan utilitas pusat agar aturan password konsisten di seluruh aplikasi
    validatePasswordStrength(value);
    return true;
  }),
];

/**
 * Validasi untuk login user.
 */
const loginValidation = [
  body("email").trim().toLowerCase().isEmail().withMessage("Format email tidak valid"),
  body("password").notEmpty().withMessage("Password tidak boleh kosong"),
];

/**
 * Validasi untuk permintaan lupa password.
 */
const forgotPasswordValidation = [
  body("email").trim().toLowerCase().isEmail().withMessage("Format email tidak valid"),
];

/**
 * Validasi untuk reset password.
 */
const resetPasswordValidation = [
  body("token").notEmpty().withMessage("Token tidak boleh kosong"),
  body("newPassword").custom((value) => {
    validatePasswordStrength(value);
    return true;
  }),
];

export const authValidation = {
  register: registerValidation,
  login: loginValidation,
  forgotPassword: forgotPasswordValidation,
  resetPassword: resetPasswordValidation,
};
