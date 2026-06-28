import CommonError from '../../errors/CommonError.js';
import { get, set } from '../../lib/cache.js';
import { 
    SIG_TYPE_CACHE_TTL_SECONDS,
    sigTypeCacheKey,
    findSignatureForVerification, 
    updateSignature, 
    formatVerificationMetadata,
    typesExcept,
    isUnlockFailFastError
} from './VerificationHelper.js';

export class VerificationCommandUseCases {
    constructor(repositories) {
        this.repositories = repositories;
    }

    async unlockVerification(signatureId, type, inputCode) {
        const sig = await findSignatureForVerification(this.repositories, type, signatureId);
        if (!sig) return null;

        if (sig.lockedUntil && new Date() < new Date(sig.lockedUntil)) {
            const waitTime = Math.ceil((new Date(sig.lockedUntil) - new Date()) / 60000);
            throw CommonError.Forbidden(`Dokumen terkunci sementara. Coba lagi dalam ${waitTime} menit.`);
        }

        if (!sig.accessCode || sig.accessCode !== inputCode) {
            const newRetryCount = (sig.retryCount || 0) + 1;
            const MAX_ATTEMPTS = 3;

            if (newRetryCount >= MAX_ATTEMPTS) {
                const lockTime = new Date(Date.now() + 30 * 60 * 1000); 
                await updateSignature(this.repositories, type, sig.id, { retryCount: newRetryCount, lockedUntil: lockTime });
                throw CommonError.Forbidden("Terlalu banyak percobaan salah. Dokumen dikunci selama 30 menit.");
            } else {
                await updateSignature(this.repositories, type, sig.id, { retryCount: newRetryCount });
                const sisa = MAX_ATTEMPTS - newRetryCount;
                throw CommonError.BadRequest(`PIN Salah. Sisa percobaan: ${sisa} kali.`);
            }
        }

        if (sig.retryCount > 0 || sig.lockedUntil) {
            await updateSignature(this.repositories, type, sig.id, { retryCount: 0, lockedUntil: null });
        }

        return {
            ...formatVerificationMetadata(sig, type, true), 
            isLocked: false,
            requireUpload: true
        };
    }

    async searchUnlock(signatureId, inputCode) {
        const cachedType = await get(sigTypeCacheKey(signatureId));
        const cachedResult = await this._tryUnlockWithType(signatureId, cachedType, inputCode);
        if (cachedResult) return cachedResult;

        for (const type of typesExcept(cachedType)) {
            const result = await this._tryUnlockWithType(signatureId, type, inputCode);
            if (result) {
                await set(sigTypeCacheKey(signatureId), type, SIG_TYPE_CACHE_TTL_SECONDS);
                return result;
            }
        }
        return null;
    }

    async _tryUnlockWithType(signatureId, type, inputCode) {
        if (!type) return null;
        try {
            return await this.unlockVerification(signatureId, type, inputCode);
        } catch (error) {
            if (isUnlockFailFastError(error)) throw error;
            return null;
        }
    }
}
