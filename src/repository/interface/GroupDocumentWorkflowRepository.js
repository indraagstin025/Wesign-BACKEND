/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data GroupDocumentWorkflowRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class GroupDocumentWorkflowRepository {
  async createGroupDocumentAtomic({ userId, groupId, title, url, hash, signerUserIds = [], maxFiles }) {
    throw new Error("Metode createGroupDocumentAtomic belum diimplementasikan.");
  }

  async assignToGroupAtomic({ documentId, groupId, userId, signerUserIds = [], maxFiles }) {
    throw new Error("Metode assignToGroupAtomic belum diimplementasikan.");
  }

  async unassignFromGroupAtomic({ groupId, documentId }) {
    throw new Error("Metode unassignFromGroupAtomic belum diimplementasikan.");
  }

  async replaceSignersAndStatusAtomic({ groupId, documentId, newUserIds = [] }) {
    throw new Error("Metode replaceSignersAndStatusAtomic belum diimplementasikan.");
  }

  async finalizeGroupOutcomeAtomic({
    documentId,
    groupId,
    userId,
    publicUrl,
    signedFileHash,
    auditTrailUrl = null,
    firstSignatureId = null,
    accessCode = null,
  }) {
    throw new Error("Metode finalizeGroupOutcomeAtomic belum diimplementasikan.");
  }

}

export default GroupDocumentWorkflowRepository;
