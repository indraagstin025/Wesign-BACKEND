import { body, param } from 'express-validator';
import { validatePasswordStrength } from '../utils/validationUtils.js';

/**
 * Validasi untuk membuat user baru oleh admin.
 */
const createUserValidation = [
    body('email')
        .isEmail()
        .withMessage('Format email tidak valid.')
        .normalizeEmail(),
    body('name')
        .notEmpty()
        .withMessage('Nama tidak boleh kosong.')
        .trim(),
    body('password').custom((value) => {
        // Menggunakan utilitas pusat agar aturan password konsisten
        validatePasswordStrength(value);
        return true;
    }),
    body('isSuperAdmin')
        .optional()
        .isBoolean()
        .withMessage('Nilai isSuperAdmin harus boolean (true/false).'),
];

/**
 * Validasi untuk parameter URL saat menghapus user.
 */
const deleteUserValidation = [
    param('userId')
        .isUUID()
        .withMessage('Format User ID tidak valid.'),
];

/**
 * Validasi untuk memperbarui data pengguna.
 */
const updateUserValidation = [
    param('userId')
        .isUUID()
        .withMessage('Format User ID tidak valid.'),
    body('email')
        .optional()
        .isEmail()
        .withMessage('Format email tidak valid.')
        .normalizeEmail(),
    body('name')
        .optional()
        .notEmpty()
        .withMessage('Nama tidak boleh kosong.')
        .trim(),
    // Jika password diisi, validasi menggunakan utilitas pusat.
    body('password')
        .optional({ checkFalsy: true })
        .custom((value) => {
            if (value) {
                validatePasswordStrength(value);
            }
            return true;
        }),
    body('isSuperAdmin')
        .optional()
        .isBoolean()
        .withMessage('Nilai isSuperAdmin harus boolean (true/false).'),
];

export const adminValidation = {
    createUser: createUserValidation,
    deleteUser: deleteUserValidation,
    updateUser: updateUserValidation,
};