import { get, set } from '../../lib/cache.js';
import {
    SIG_TYPE_CACHE_TTL_SECONDS,
    sigTypeCacheKey,
    findSignatureForVerification,
    formatVerificationMetadata,
    isSignatureVerifiable,
    assertAccessCodeWithLockout,
    typesExcept,
    isUnlockFailFastError,
} from './VerificationHelper.js';

export class VerificationCommandUseCases {
    constructor(repositories) {
        this.repositories = repositories;
    }

    async unlockVerification(signatureId, type, inputCode) {
        const sig = await findSignatureForVerification(this.repositories, type, signatureId);
        if (!isSignatureVerifiable(sig, type)) return null;

        await assertAccessCodeWithLockout(this.repositories, type, sig, inputCode);

        return {
            ...formatVerificationMetadata(sig, type, true),
            isLocked: false,
            requireUpload: true,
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
