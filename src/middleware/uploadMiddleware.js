import multer from 'multer';
import { DOCUMENT_LIMITS } from '../config/constants.js';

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
const uploadImgRaw = createMulterRaw(imageFileFilter, DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE);
const uploadPdfRaw = createMulterRaw(pdfFileFilter, DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE);

export const uploadPersonalDocument = withErrorHandling(uploadPersonalDocRaw, DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE);
export const uploadGroupDocument = withErrorHandling(uploadGroupDocRaw, DOCUMENT_LIMITS.GROUP_MAX_FILE_SIZE);
export const uploadPackageDocument = withErrorHandling(uploadPackageDocRaw, DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE);

// Backward compatibility untuk import lama. Default dokumen tunggal = personal/group 10 MB.
export const uploadDocument = uploadPersonalDocument;
export const uploadImage = withErrorHandling(uploadImgRaw, DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE);
export const uploadPdfForVerification = withErrorHandling(uploadPdfRaw, DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE);
export const uploadPackageDocumentsArray = uploadPackageDocument.array("documentFiles", 5);
export const uploadDocumentsArray = uploadPackageDocumentsArray;
