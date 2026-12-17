import crypto from 'node:crypto';
import CommonError from '../../errors/CommonError.js';
import { get, set } from '../../lib/cache.js';
import {
    SIG_TYPE_CACHE_TTL_SECONDS,
    sigTypeCacheKey,
    findSignatureForVerification,
    formatVerificationMetadata,
    extractStoredHash,
    extractDocumentTitle,
    isSignatureVerifiable,
    isConstantTimeEqual,
    assertAccessCodeWithLockout,
    typesExcept,
    isUnlockFailFastError,
    isGroupNotFinalizedError,
} from './VerificationHelper.js';

export class VerificationQueryUseCases {
    constructor(repositories) {
        this.repositories = repositories;
    }

    async getVerificationDetails(signatureId, type = null) {
        if (!type) return await this.searchVerificationDetails(signatureId);

        const sig = await findSignatureForVerification(this.repositories, type, signatureId);
        if (!isSignatureVerifiable(sig, type)) return null;

        if (sig.accessCode) {
            const isTimeLocked = sig.lockedUntil && new Date() < new Date(sig.lockedUntil);
            return {
                isLocked: true,
                signatureId: sig.id,
                documentTitle: extractDocumentTitle(sig, type) || "Dokumen Terkunci",
                type: type,
                message: isTimeLocked
                    ? "Akses dibekukan sementara karena terlalu banyak percobaan gagal."
                    : "Dokumen dilindungi kode akses (PIN). Silakan masukkan PIN yang tertera di dokumen.",
                lockedUntil: sig.lockedUntil,
            };
        }

        return formatVerificationMetadata(sig, type);
    }

    async verifyUploadedFile(signatureId, type, uploadedFileBuffer, inputAccessCode = null) {
        const sig = await findSignatureForVerification(this.repositories, type, signatureId);
        if (!isSignatureVerifiable(sig, type)) return null;

        if (sig.accessCode) {
            if (sig.lockedUntil && new Date() < new Date(sig.lockedUntil)) {
                const waitTime = Math.ceil((new Date(sig.lockedUntil) - new Date()) / 60000);
                throw CommonError.Forbidden(`Dokumen terkunci sementara. Coba lagi dalam ${waitTime} menit.`);
            }

            if (!inputAccessCode) {
                return { isLocked: true, signatureId: sig.id, type: type, message: "PIN diperlukan." };
            }

            await assertAccessCodeWithLockout(this.repositories, type, sig, inputAccessCode);
        }

        const storedHash = extractStoredHash(sig, type);
        if (!storedHash) throw CommonError.InternalServerError("Data hash dokumen final tidak ditemukan.");

        const recalculateHash = crypto.createHash("sha256").update(uploadedFileBuffer).digest("hex");
        const isHashMatch = isConstantTimeEqual(storedHash, recalculateHash);

        const metadata = formatVerificationMetadata(sig, type);

        return {
            ...metadata,
            recalculatedFileHash: recalculateHash,
            verificationStatus: isHashMatch ? "VALID" : "INVALID",
            isHashMatch: isHashMatch,
            isLocked: false,
        };
    }

    async searchVerificationDetails(signatureId) {
        const cachedType = await get(sigTypeCacheKey(signatureId));
        if (cachedType) {
            const details = await this.getVerificationDetails(signatureId, cachedType);
            if (details) return details;
        }

        for (const type of typesExcept(cachedType)) {
            try {
                const details = await this.getVerificationDetails(signatureId, type);
                if (details) {
                    await set(sigTypeCacheKey(signatureId), type, SIG_TYPE_CACHE_TTL_SECONDS);
                    return details;
                }
            } catch {
                // Ignore failure and try next verification type
            }
        }
        return null;
    }

    async searchVerifyFile(signatureId, fileBuffer, accessCode = null) {
        const cachedType = await get(sigTypeCacheKey(signatureId));
        const cachedResult = await this._tryVerifyFileWithType(signatureId, cachedType, fileBuffer, accessCode);
        if (cachedResult) return cachedResult;

        for (const type of typesExcept(cachedType)) {
            const result = await this._tryVerifyFileWithType(signatureId, type, fileBuffer, accessCode);
            if (result) {
                await set(sigTypeCacheKey(signatureId), type, SIG_TYPE_CACHE_TTL_SECONDS);
                return result;
            }
        }
        return null;
    }

    async _tryVerifyFileWithType(signatureId, type, fileBuffer, accessCode) {
        if (!type) return null;
        try {
            return await this.verifyUploadedFile(signatureId, type, fileBuffer, accessCode);
        } catch (error) {
            if (isUnlockFailFastError(error) || isGroupNotFinalizedError(type, error)) {
                throw error;
            }
            return null;
        }
    }
}
