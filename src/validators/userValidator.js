import { body, param } from 'express-validator';
import { PROFILE_UPDATE_FIELDS } from '../application/users/UserProfileDTO.js';

// eslint-disable-next-line no-control-regex -- sengaja menolak karakter kontrol
const CONTROL_CHARS_REGEX = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/;
const TOUR_KEY_REGEX = /^[a-z0-9_]{1,64}$/;

/**
 * Menolak field yang tidak dikenal. Ini mencegah field baru di schema
 * otomatis menjadi writable hanya karena ada di req.body.
 *
 * @param {readonly string[]} allowedFields
 */
const rejectUnknownFields = (allowedFields) => {
    const allowed = new Set(allowedFields);
    return body().custom((_value, { req }) => {
        const unknown = Object.keys(req.body || {}).filter((key) => !allowed.has(key));
        if (unknown.length > 0) {
            throw new Error(`Field tidak diizinkan: ${unknown.join(', ')}.`);
        }
        return true;
    });
};

/**
 * Validasi untuk pembaruan profil user (update profile).
 *
 * Tidak memakai `.escape()`. Escaping saat menyimpan merusak data
 * (mis. "O'Brien & Co" menjadi entity ganda) dan bukan pengganti output
 * encoding. Nilai disimpan apa adanya setelah validasi tipe/panjang.
 */
const profileFieldValidators = [
    body('name')
        .optional()
        .isString().withMessage('Nama harus berupa teks.')
        .trim()
        .isLength({ max: 100 }).withMessage('Nama maksimal 100 karakter.')
        .notEmpty().withMessage('Nama tidak boleh kosong jika diisi.'),
    body('phoneNumber')
        .optional()
        .isString().withMessage('Nomor Telepon harus berupa teks.')
        .trim()
        .notEmpty().withMessage('Nomor Telepon tidak boleh kosong jika diisi.')
        .isMobilePhone('id-ID').withMessage('Format nomor telepon Indonesia tidak valid.'),
    body('title')
        .optional()
        .isString().withMessage('Jabatan harus berupa teks.')
        .trim()
        .isLength({ max: 100 }).withMessage('Jabatan maksimal 100 karakter.')
        .notEmpty().withMessage('Jabatan tidak boleh kosong jika diisi.'),
    body('company')
        .optional()
        .isString().withMessage('Perusahaan harus berupa teks.')
        .trim()
        .isLength({ max: 150 }).withMessage('Perusahaan maksimal 150 karakter.')
        .notEmpty().withMessage('Perusahaan tidak boleh kosong jika diisi.'),
    body('address')
        .optional()
        .isString().withMessage('Alamat harus berupa teks.')
        .trim()
        .isLength({ max: 500 }).withMessage('Alamat maksimal 500 karakter.')
        .notEmpty().withMessage('Alamat tidak boleh kosong jika diisi.'),
    body('profilePictureId')
        .optional()
        .isUUID().withMessage('Format ID foto profil tidak valid.'),
];

const updateProfileValidator = [
    ...profileFieldValidators,

    rejectUnknownFields([...PROFILE_UPDATE_FIELDS, 'profilePictureId']),

    // Custom logic untuk memastikan ada data yang dikirim
    body().custom((_value, { req }) => {
        const fields = PROFILE_UPDATE_FIELDS.filter(
            (field) => req.body?.[field] !== undefined && req.body?.[field] !== '',
        );
        const isBodyEmpty = fields.length === 0 && !req.body?.profilePictureId;
        const isFileEmpty = !req.file;

        if (isBodyEmpty && isFileEmpty) {
            throw new Error('Tidak ada data yang dikirim. Minimal isi satu kolom atau unggah satu foto untuk diperbarui.');
        }
        return true;
    }),
];

// Validasi untuk parameter URL
const pictureIdValidator = [
    param('pictureId').isUUID().withMessage('Format ID foto di URL tidak valid.'),
];

const tourProgressValidator = [
    body('tourKey')
        .exists({ checkFalsy: true }).withMessage('tourKey wajib diisi.')
        .isString().withMessage('tourKey harus berupa teks.')
        .trim()
        .matches(TOUR_KEY_REGEX).withMessage('tourKey hanya boleh berisi huruf kecil, angka, dan garis bawah (maksimal 64 karakter).'),
    rejectUnknownFields(['tourKey']),
];

const createReportValidator = [
    body('title')
        .exists({ checkFalsy: true }).withMessage('Judul laporan wajib diisi.')
        .isString().withMessage('Judul laporan harus berupa teks.')
        .trim()
        .isLength({ min: 1, max: 200 }).withMessage('Judul laporan maksimal 200 karakter.')
        .matches(CONTROL_CHARS_REGEX).withMessage('Judul laporan mengandung karakter kontrol yang tidak valid.'),
    body('description')
        .exists({ checkFalsy: true }).withMessage('Deskripsi laporan wajib diisi.')
        .isString().withMessage('Deskripsi laporan harus berupa teks.')
        .trim()
        .isLength({ min: 1, max: 5000 }).withMessage('Deskripsi laporan maksimal 5.000 karakter.')
        .matches(CONTROL_CHARS_REGEX).withMessage('Deskripsi laporan mengandung karakter kontrol yang tidak valid.'),
    rejectUnknownFields(['title', 'description']),
];

export const userValidation = {
    updateProfile: updateProfileValidator,
    pictureIdParam: pictureIdValidator,
    tourProgress: tourProgressValidator,
    createReport: createReportValidator,
};
