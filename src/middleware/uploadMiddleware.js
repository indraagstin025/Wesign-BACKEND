import multer from 'multer';

import { AVATAR_LIMITS, DOCUMENT_LIMITS } from '../config/constants.js';
import { checkMagicBytes } from '../utils/fileSignature.js';


// 1. Konfigurasi Storage (Wajib MemoryStorage karena Service butuh Buffer)
const storage = multer.memoryStorage();

const toSizeLabel = (bytes) => `${Math.round(bytes / (1024 * 1024))}MB`;

/**
 * ==========================================
 * FILTER LOGIC
 * ==========================================
 */

const documentFileFilter = (req, file, cb) => {
    const allowedMimeTypes = [
        'application/pdf',
        'application/msword', // .doc
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document' // .docx
    ];

    if (allowedMimeTypes.includes(file.mimetype)) {
        cb(null, true);
    } else {
        const err = new Error('Format file tidak didukung. Hanya PDF dan Word yang diizinkan.');
        err.code = 'INVALID_FILE_TYPE';
        cb(err, false);
    }
};

const imageFileFilter = (req, file, cb) => {
    const allowedMimeTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

    if (allowedMimeTypes.includes(file.mimetype)) {
        cb(null, true);
    } else {
        const err = new Error('Format file tidak didukung. Harap unggah file Gambar (JPG, PNG, atau WEBP).');
        err.code = 'INVALID_FILE_TYPE';
        cb(err, false);
    }
};

const pdfFileFilter = (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
        cb(null, true);
    } else {
        const err = new Error('Format file salah. Hanya file PDF yang diizinkan untuk proses ini.');
        err.code = 'INVALID_FILE_TYPE';
        cb(err, false);
    }
};

/**
 * Helper: Membuat Instance Multer Asli
 */
const createMulterRaw = (filterFn, maxFileSizeBytes) => {
    return multer({
        storage: storage,
        limits: {
            fileSize: maxFileSizeBytes,
        },
        fileFilter: filterFn,
    });
};

/**
 * ==========================================
 * MAGIC WRAPPER (Solusi Error .single is not a function)
 * ==========================================
 */
const normalizeUploadError = (err, maxFileSizeBytes) => {
    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            err.message = `Ukuran file terlalu besar. Batas maksimum adalah ${toSizeLabel(maxFileSizeBytes)}.`;
        }
    } else if (!err.code) {
        err.code = 'UPLOAD_ERROR';
    }

    err.status = 'fail';
    err.statusCode = 400;
    err.isUploadError = true;
    err.maxFileSizeBytes = maxFileSizeBytes;
    return err;
};

const withErrorHandling = (multerInstance, maxFileSizeBytes) => {
    return {
        single: (fieldName) => (req, res, next) => {
            const upload = multerInstance.single(fieldName);

            upload(req, res, (err) => {
                if (err) {
                    return next(normalizeUploadError(err, maxFileSizeBytes));
                }
                next();
            });
        },
        array: (fieldName, maxCount) => (req, res, next) => {
            const upload = multerInstance.array(fieldName, maxCount);
            upload(req, res, (err) => {
                if (err) {
                    return next(normalizeUploadError(err, maxFileSizeBytes));
                }
                next();
            });
        }
    };
};

/**
 * ==========================================
 * EXPORTS (Middleware Siap Pakai)
 * ==========================================
 */
const uploadPersonalDocRaw = createMulterRaw(documentFileFilter, DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE);
const uploadGroupDocRaw = createMulterRaw(documentFileFilter, DOCUMENT_LIMITS.GROUP_MAX_FILE_SIZE);
const uploadPackageDocRaw = createMulterRaw(documentFileFilter, DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE);
const uploadImgRaw = createMulterRaw(imageFileFilter, AVATAR_LIMITS.MAX_FILE_SIZE);
const uploadPdfRaw = createMulterRaw(pdfFileFilter, DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE);

export const uploadPersonalDocument = withErrorHandling(uploadPersonalDocRaw, DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE);
export const uploadGroupDocument = withErrorHandling(uploadGroupDocRaw, DOCUMENT_LIMITS.GROUP_MAX_FILE_SIZE);
export const uploadPackageDocument = withErrorHandling(uploadPackageDocRaw, DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE);

// Backward compatibility untuk import lama. Default dokumen tunggal = personal/group 10 MB.
export const uploadDocument = uploadPersonalDocument;
export const uploadImage = withErrorHandling(uploadImgRaw, AVATAR_LIMITS.MAX_FILE_SIZE);
export const uploadPdfForVerification = withErrorHandling(uploadPdfRaw, DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE);
// ==========================================
// [BUG-27 FIX] Limit file untuk Multer upload.
// ==========================================
// Multer pakai memoryStorage → seluruh file masuk RAM sebelum diproses.
// 50 file × 10 MB = 500 MB RAM per request → OOM risk di container 512 MB.
// Karena itu Multer path dibatasi angka kecil (5), sedangkan presigned-URL
// path (yang tidak lewat RAM backend) boleh sampai MAX_PACKAGE_DOCUMENTS.
// Angka 5 ini SENGAJA dipertahankan konsisten dengan bisnis rule
// "maks 5 dokumen per paket via multipart upload".
const MAX_MULTER_PACKAGE_FILES = DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS;
// [P1-01] Magic bytes validation untuk semua upload types.
// Menggunakan utility checkMagicBytes dari src/utils/fileSignature.js
// yang mendukung PDF, DOC, DOCX, JPEG, PNG, dan WEBP.

const validateFilesMagicBytes = (files) => {
    for (const file of files) {
        if (!checkMagicBytes(file.buffer, file.mimetype)) {
            const err = new Error(
                `File "${file.originalname}" tidak sesuai format yang dideklarasikan ` +
                `(${file.mimetype}). Kemungkinan file telah dimanipulasi.`,
            );
            err.code = 'INVALID_FILE_CONTENT';
            err.status = 'fail';
            err.statusCode = 400;
            err.isUploadError = true;
            throw err;
        }
    }
};

const validatePackageDocumentsMagicBytes = (req, _res, next) => {
    try {
        validateFilesMagicBytes(req.files || []);
        next();
    } catch (err) {
        next(err);
    }
};

// [P1-01] Middleware magic bytes untuk single file upload (dokumen personal/group/image).
const validateSingleFileMagicBytes = (req, _res, next) => {
    try {
        if (req.file) {
            validateFilesMagicBytes([req.file]);
        }
        next();
    } catch (err) {
        next(err);
    }
};

// Gabung: multer.array + magic byte validation sebagai satu rantai middleware.
// Express menerima array of middleware — flatten otomatis.
export const uploadPackageDocumentsArray = [
    uploadPackageDocument.array("documentFiles", MAX_MULTER_PACKAGE_FILES),
    validatePackageDocumentsMagicBytes,
];

// Alias lama — tetap kompatibel dengan import yang sudah ada.
export const uploadDocumentsArray = uploadPackageDocumentsArray;

// [P1-01] Wrapper dengan magic bytes validation untuk single file uploads.
export const uploadPersonalDocumentWithValidation = [
    uploadPersonalDocument.single("file"),
    validateSingleFileMagicBytes,
];

export const uploadGroupDocumentWithValidation = [
    uploadGroupDocument.single("file"),
    validateSingleFileMagicBytes,
];

export const uploadImageWithValidation = [
    uploadImage.single("file"),
    validateSingleFileMagicBytes,
];

// Avatar memakai nama field `profilePicture` dan batas 2 MB. Magic bytes
// diperiksa di sini, lalu use case melakukan re-encode sharp secara fail-closed.
export const uploadAvatar = uploadImage;
export const uploadAvatarWithValidation = [
    uploadAvatar.single("profilePicture"),
    validateSingleFileMagicBytes,
];

export const uploadPdfForVerificationWithValidation = [
    uploadPdfForVerification.single("file"),
    validateSingleFileMagicBytes,
];
