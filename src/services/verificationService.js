import CommonError from '../errors/CommonError.js';
import { VerificationUseCases } from '../application/verification/VerificationUseCases.js';

export class VerificationService {
    constructor(repositories) {
        if (!repositories || !repositories.PERSONAL || !repositories.GROUP || !repositories.PACKAGE) {
            throw CommonError.InternalServerError("VerificationService: Repositories wajib lengkap (PERSONAL, GROUP, PACKAGE).");
        }
        
        this.useCases = new VerificationUseCases(repositories);
    }

    async getVerificationDetails(signatureId, type = null) {
        return this.useCases.getVerificationDetails(signatureId, type);
    }

    async unlockVerification(signatureId, type, inputCode) {
        return this.useCases.unlockVerification(signatureId, type, inputCode);
    }

    async verifyUploadedFile(signatureId, type, uploadedFileBuffer, inputAccessCode = null) {
        return this.useCases.verifyUploadedFile(signatureId, type, uploadedFileBuffer, inputAccessCode);
    }

    async searchVerificationDetails(signatureId) {
        return this.useCases.searchVerificationDetails(signatureId);
    }

    async searchUnlock(signatureId, inputCode) {
        return this.useCases.searchUnlock(signatureId, inputCode);
    }

    async searchVerifyFile(signatureId, fileBuffer, accessCode = null) {
        return this.useCases.searchVerifyFile(signatureId, fileBuffer, accessCode);
    }
}
