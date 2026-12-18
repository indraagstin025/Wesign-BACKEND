import crypto from 'node:crypto';
import CommonError from '../../errors/CommonError.js';

export const SIG_TYPE_CACHE_TTL_SECONDS = 60 * 60;
export const VERIFICATION_TYPES = Object.freeze(["PERSONAL", "PACKAGE"]);
export const MAX_PIN_ATTEMPTS = 3;
export const PIN_LOCK_DURATION_MS = 30 * 60 * 1000;

export const sigTypeCacheKey = (signatureId) => `sig:type:${signatureId}`;

export function getRepository(repositories, type) {
    const repo = repositories[type];
    if (!repo) throw CommonError.BadRequest(`Tipe verifikasi '${type}' tidak dikenal.`);
    return repo;
}

export async function findSignatureForVerification(repositories, type, signatureId) {
    const repo = getRepository(repositories, type);
    if (type === 'PACKAGE') {
        return await repo.findPackageSignatureById(signatureId);
    }
    return await repo.findByIdForVerification(signatureId);
}

export async function updateSignature(repositories, type, id, data) {
    const repo = getRepository(repositories, type);
    if (type === 'PACKAGE') {
        return await repo.updateSignature(id, data);
    }
    return await repo.update(id, data);
}

/**
 * Perbandingan string secara constant-time menggunakan digest SHA-256
 * agar panjang input tidak membocorkan informasi waktu (timing side-channel).
 */
export function isConstantTimeEqual(expected, actual) {
    if (typeof expected !== 'string' || typeof actual !== 'string') return false;
    const expectedDigest = crypto.createHash('sha256').update(expected).digest();
    const actualDigest = crypto.createHash('sha256').update(actual).digest();
    return crypto.timingSafeEqual(expectedDigest, actualDigest);
}

/**
 * Resolve DocumentVersion sumber hash final untuk verifikasi.
 *
 * Prioritas:
 * 1. Versi langsung yang diikat ke signature jika sudah punya `signedFileHash`.
 * 2. Fallback kompatibilitas mundur: bila dokumen sudah `completed` dan
 *    `document.currentVersion.signedFileHash` tersedia (untuk record lama
 *    yang masih menunjuk versi sumber), pakai `currentVersion`.
 *
 * TIDAK PERNAH fallback ke `hash` (dokumen asli belum ditandatangani).
 */
export function resolveVerificationDocumentVersion(sig, type) {
    const sigDocVersion = type === 'PACKAGE' ? sig?.packageDocument?.docVersion : sig?.documentVersion;
    if (!sigDocVersion) return null;

    if (sigDocVersion.signedFileHash) {
        return sigDocVersion;
    }

    const doc = sigDocVersion.document;
    const isCompleted = String(doc?.status || '').toLowerCase() === 'completed';
    if (isCompleted && doc?.currentVersion?.signedFileHash) {
        return doc.currentVersion;
    }

    return sigDocVersion;
}

export function extractStoredHash(sig, type) {
    const resolvedVersion = resolveVerificationDocumentVersion(sig, type);
    return resolvedVersion?.signedFileHash || null;
}

export function extractDocumentTitle(sig, type) {
    const docVersion = type === 'PACKAGE' ? sig?.packageDocument?.docVersion : sig?.documentVersion;
    return docVersion?.document?.title;
}

/**
 * Validasi kelayakan signature untuk verifikasi publik (fail-closed):
 * - Record signature harus ada dan belum di-soft-delete.
 * - Status signature harus `SIGNED` (menolak `DRAFT`, `PENDING`, `REJECTED`).
 * - Dokumen terkait harus belum di-soft-delete dan berstatus `completed`.
 * - Untuk PACKAGE, paket terkait tidak boleh berstatus soft-deleted.
 * - Harus memiliki `signedFileHash` final (bukan hash dokumen asli).
 */
export function isSignatureVerifiable(sig, type) {
    if (!sig || sig.deletedAt) return false;

    const status = String(sig.status || '').toUpperCase();
    if (status !== 'SIGNED') return false;

    const sigDocVersion = type === 'PACKAGE' ? sig.packageDocument?.docVersion : sig.documentVersion;
    const doc = sigDocVersion?.document;
    if (!doc || doc.deletedAt) return false;

    if (String(doc.status || '').toLowerCase() !== 'completed') return false;

    if (type === 'PACKAGE' && sig.packageDocument?.package?.deletedAt) {
        return false;
    }

    return Boolean(extractStoredHash(sig, type));
}

/**
 * Validasi kode akses (PIN) dengan proteksi lockout konsisten di DB
 * untuk semua jalur verifikasi (`/unlock` dan `/verify-file`).
 */
export async function assertAccessCodeWithLockout(repositories, type, sig, inputCode) {
    if (sig.lockedUntil && new Date() < new Date(sig.lockedUntil)) {
        const waitTime = Math.ceil((new Date(sig.lockedUntil) - new Date()) / 60000);
        throw CommonError.Forbidden(`Dokumen terkunci sementara. Coba lagi dalam ${waitTime} menit.`);
    }

    if (!sig.accessCode || !inputCode || !isConstantTimeEqual(String(sig.accessCode), String(inputCode))) {
        const newRetryCount = (sig.retryCount || 0) + 1;

        if (newRetryCount >= MAX_PIN_ATTEMPTS) {
            const lockTime = new Date(Date.now() + PIN_LOCK_DURATION_MS);
            await updateSignature(repositories, type, sig.id, { retryCount: newRetryCount, lockedUntil: lockTime });
            throw CommonError.Forbidden("Terlalu banyak percobaan salah. Dokumen dikunci selama 30 menit.");
        }

        await updateSignature(repositories, type, sig.id, { retryCount: newRetryCount });
        const sisa = MAX_PIN_ATTEMPTS - newRetryCount;
        throw CommonError.BadRequest(`PIN Salah. Sisa percobaan: ${sisa} kali.`);
    }

    if (sig.retryCount > 0 || sig.lockedUntil) {
        await updateSignature(repositories, type, sig.id, { retryCount: 0, lockedUntil: null });
    }
}

/**
 * Masking alamat IP penandatangan sebelum diekspos ke endpoint verifikasi publik
 * untuk melindungi privasi (PII) sembari tetap memberi konteks jaringan umum.
 */
export function maskIpAddress(ip) {
    if (!ip || typeof ip !== 'string') return '-';
    const trimmed = ip.trim();
    if (!trimmed) return '-';

    const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
    const ipv4Parts = normalized.split('.');
    if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d{1,3}$/.test(p))) {
        return `${ipv4Parts[0]}.${ipv4Parts[1]}.xxx.xxx`;
    }

    if (normalized === '::1') {
        return 'local (masked)';
    }

    if (normalized.includes(':')) {
        const segments = normalized.split(':').filter(Boolean);
        const prefix = segments.slice(0, 2).join(':') || 'ipv6';
        return `${prefix}:xxxx:xxxx`;
    }

    return 'masked';
}

export function formatVerificationMetadata(sig, type, isMasked = false) {
    const sigDocVersion = type === 'PACKAGE' ? sig.packageDocument?.docVersion : sig.documentVersion;
    const signer = sig.signer;
    const storedHash = extractStoredHash(sig, type);
    const documentTitle = sigDocVersion?.document?.title;

    if (isMasked) {
        return {
            signerName: null,
            signerEmail: null,
            signerIpAddress: null,
            signedAt: null,
            documentTitle: documentTitle || "Judul Tersembunyi",
            storedFileHash: storedHash,
            verificationStatus: "REGISTERED",
            type: type
        };
    }

    return {
        signerName: signer?.name || "Unknown",
        signerEmail: signer?.email || "-",
        signerIpAddress: maskIpAddress(sig.ipAddress),
        documentTitle: documentTitle || "Untitled",
        signedAt: sig.signedAt || null,
        storedFileHash: storedHash,
        verificationStatus: storedHash ? "REGISTERED" : "PENDING",
        verificationMessage: storedHash ? "Tanda tangan terdaftar dan valid." : "Menunggu proses finalisasi.",
        type: type,
    };
}

export function typesExcept(cachedType) {
    return VERIFICATION_TYPES.filter((type) => type !== cachedType);
}

export function isUnlockFailFastError(error) {
    return error.statusCode === 400 || error.statusCode === 403;
}
