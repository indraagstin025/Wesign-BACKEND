import { body, param } from 'express-validator';

/**
 * Validasi untuk pembaruan profil user (update profile).
 * Menambahkan sanitasi .escape() untuk keamanan XSS dan .isLength() untuk integritas data.
 */
const updateProfileValidator = [
    body('name')
        .optional()
        .trim()
        .isLength({ max: 100 }).withMessage('Nama maksimal 100 karakter.')
        .escape()
        .notEmpty().withMessage('Nama tidak boleh kosong jika diisi.'),
    body('phoneNumber')
        .optional()
        .trim()
        .notEmpty().withMessage('Nomor Telepon tidak boleh kosong jika diisi.')
        .isMobilePhone('id-ID').withMessage('Format nomor telepon Indonesia tidak valid.'),
    body('title')
        .optional()
        .trim()
        .isLength({ max: 100 }).withMessage('Jabatan maksimal 100 karakter.')
        .escape()
        .notEmpty().withMessage('Jabatan tidak boleh kosong jika diisi.'),
    body('address')
        .optional()
        .trim()
        .isLength({ max: 500 }).withMessage('Alamat maksimal 500 karakter.')
        .escape()
        .notEmpty().withMessage('Alamat tidak boleh kosong jika diisi.'),
    body('profilePictureId')
        .optional()
        .isUUID().withMessage('Format ID foto profil tidak valid.'),
    
    // Custom logic untuk memastikan ada data yang dikirim
    body().custom((value, { req }) => {
        const { name, phoneNumber, title, address, profilePictureId } = req.body;
        const file = req.file;

        const isBodyEmpty = !name && !phoneNumber && !title && !address && !profilePictureId;
        const isFileEmpty = !file;

        if (isBodyEmpty && isFileEmpty) {
            throw new Error('Tidak ada data yang dikirim. Minimal isi satu kolom atau unggah satu foto untuk diperbarui.');
        }
        return true;
    })
];

// Validasi untuk parameter URL
const pictureIdValidator = [
    param('pictureId').isUUID().withMessage('Format ID foto di URL tidak valid.')
];

export const userValidation = {
    updateProfile: updateProfileValidator,
    pictureIdParam: pictureIdValidator,
};