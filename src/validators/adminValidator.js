import { body, param, query } from 'express-validator';
import { validatePasswordStrength } from '../utils/validationUtils.js';

const ADMIN_USER_STATUSES = Object.freeze(["ACTIVE", "INACTIVE", "SUSPENDED"]);
const ADMIN_DOC_STATUSES = Object.freeze([
    "draft",
    "pending",
    "finalizing",
    "completed",
    "archived",
    "rejected",
    "expired",
]);
const REPORT_STATUSES = Object.freeze(["PENDING", "IN_PROGRESS", "RESOLVED", "REJECTED"]);
const REPORT_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ADMIN_USER_UPDATE_FIELDS = Object.freeze([
    "email",
    "name",
    "password",
    "isSuperAdmin",
    "userStatus",
    "isVerified",
    "phoneNumber",
    "title",
    "company",
    "address",
]);

/**
 * Menolak field yang tidak dikenal agar field baru di schema tidak otomatis
 * bisa ditulis admin hanya karena ada di req.body.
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
        .isString()
        .withMessage('Nama harus berupa teks.')
        .trim()
        .notEmpty()
        .withMessage('Nama tidak boleh kosong.')
        .isLength({ max: 100 })
        .withMessage('Nama maksimal 100 karakter.'),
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
    body('userStatus')
        .optional()
        .isIn(ADMIN_USER_STATUSES)
        .withMessage(`Status user harus salah satu dari: ${ADMIN_USER_STATUSES.join(', ')}.`),
    body('isVerified')
        .optional()
        .isBoolean()
        .withMessage('Nilai isVerified harus boolean (true/false).'),
    body('phoneNumber')
        .optional()
        .isString()
        .withMessage('Nomor Telepon harus berupa teks.')
        .trim()
        .isLength({ max: 30 })
        .withMessage('Nomor Telepon maksimal 30 karakter.'),
    body('title')
        .optional()
        .isString()
        .withMessage('Jabatan harus berupa teks.')
        .trim()
        .isLength({ max: 100 })
        .withMessage('Jabatan maksimal 100 karakter.'),
    body('company')
        .optional()
        .isString()
        .withMessage('Perusahaan harus berupa teks.')
        .trim()
        .isLength({ max: 150 })
        .withMessage('Perusahaan maksimal 150 karakter.'),
    body('address')
        .optional()
        .isString()
        .withMessage('Alamat harus berupa teks.')
        .trim()
        .isLength({ max: 500 })
        .withMessage('Alamat maksimal 500 karakter.'),
    rejectUnknownFields(ADMIN_USER_UPDATE_FIELDS),
];

const reportIdValidation = [
    param('reportId')
        .matches(REPORT_ID_REGEX)
        .withMessage('Format Report ID tidak valid.'),
];

const updateReportStatusValidation = [
    ...reportIdValidation,
    body('status')
        .isIn(REPORT_STATUSES)
        .withMessage(`Status laporan harus salah satu dari: ${REPORT_STATUSES.join(', ')}.`),
    rejectUnknownFields(['status']),
];

const getAllReportsValidation = [
    query('page')
        .optional()
        .isInt({ min: 1 })
        .withMessage('Page minimal 1.'),
    query('limit')
        .optional()
        .isInt({ min: 1, max: 100 })
        .withMessage('Limit harus antara 1 dan 100.'),
    query('status')
        .optional()
        .isIn(REPORT_STATUSES)
        .withMessage(`Status laporan harus salah satu dari: ${REPORT_STATUSES.join(', ')}.`),
];

const paginationQueryValidation = [
    query('page')
        .optional()
        .isInt({ min: 1 })
        .withMessage('Page minimal 1.'),
    query('limit')
        .optional()
        .isInt({ min: 1, max: 100 })
        .withMessage('Limit harus antara 1 dan 100.'),
    query('search')
        .optional()
        .isString()
        .trim()
        .isLength({ max: 100 })
        .withMessage('Kata kunci pencarian maksimal 100 karakter.'),
];

const getAllDocumentsValidation = [
    ...paginationQueryValidation,
    query('status')
        .optional()
        .isIn(ADMIN_DOC_STATUSES)
        .withMessage(`Status dokumen harus salah satu dari: ${ADMIN_DOC_STATUSES.join(', ')}.`),
];

const documentIdValidation = [
    param('documentId')
        .isUUID()
        .withMessage('Format Document ID tidak valid.'),
];

const forceDeleteDocumentValidation = [
    ...documentIdValidation,
    body('reason')
        .optional()
        .isString()
        .withMessage('Alasan penghapusan harus berupa teks.')
        .trim()
        .isLength({ max: 500 })
        .withMessage('Alasan penghapusan maksimal 500 karakter.'),
    rejectUnknownFields(['reason']),
];

export const adminValidation = {
    createUser: createUserValidation,
    deleteUser: deleteUserValidation,
    updateUser: updateUserValidation,
    reportId: reportIdValidation,
    updateReportStatus: updateReportStatusValidation,
    getAllReports: getAllReportsValidation,
    paginationQuery: paginationQueryValidation,
    getAllDocuments: getAllDocumentsValidation,
    documentId: documentIdValidation,
    forceDeleteDocument: forceDeleteDocumentValidation,
};
