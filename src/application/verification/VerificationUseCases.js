import { VerificationCommandUseCases } from './VerificationCommandUseCases.js';
import { VerificationQueryUseCases } from './VerificationQueryUseCases.js';

export class VerificationUseCases {
    constructor(repositories) {
        this.commands = new VerificationCommandUseCases(repositories);
        this.queries = new VerificationQueryUseCases(repositories);
    }

    // --- Commands ---
    async unlockVerification(signatureId, type, inputCode) {
        return this.commands.unlockVerification(signatureId, type, inputCode);
    }

    async searchUnlock(signatureId, inputCode) {
        return this.commands.searchUnlock(signatureId, inputCode);
    }

    // --- Queries ---
    async getVerificationDetails(signatureId, type = null) {
        return this.queries.getVerificationDetails(signatureId, type);
    }

    async verifyUploadedFile(signatureId, type, uploadedFileBuffer, inputAccessCode = null) {
        return this.queries.verifyUploadedFile(signatureId, type, uploadedFileBuffer, inputAccessCode);
    }

    async searchVerificationDetails(signatureId) {
        return this.queries.searchVerificationDetails(signatureId);
    }

    async searchVerifyFile(signatureId, fileBuffer, accessCode = null) {
        return this.queries.searchVerifyFile(signatureId, fileBuffer, accessCode);
    }
}
