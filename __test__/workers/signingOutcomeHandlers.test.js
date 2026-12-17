import { jest } from "@jest/globals";

jest.mock("../../src/application/group-management/GroupCacheHelper.js", () => ({
  invalidateGroupDocumentMutationCache: jest.fn().mockResolvedValue(undefined),
}));

import { SigningOutcomeHandlers } from "../../src/workers/signingOutcomeHandlers.js";
import { invalidateGroupDocumentMutationCache } from "../../src/application/group-management/GroupCacheHelper.js";

describe("SigningOutcomeHandlers group_finalize", () => {
  it("GD-19: memakai finalizeGroupOutcomeAtomic dan tidak menulis outcome terpisah", async () => {
    const versionRepository = {
      findMetadataById: jest.fn(),
      create: jest.fn(),
    };
    const documentRepository = {
      findByIdSimple: jest.fn(),
      update: jest.fn(),
    };
    const groupSignatureRepository = {
      update: jest.fn(),
      findFinalAccessCodeByDocumentId: jest.fn(),
    };
    const groupDocumentWorkflowRepository = {
      finalizeGroupOutcomeAtomic: jest.fn().mockResolvedValue({
        version: {
          id: "version-final",
          documentId: "doc-1",
          url: "https://cdn.test/final.pdf",
          signedFileHash: "hash-final",
          auditTrailUrl: "https://cdn.test/audit.pdf",
        },
        accessCode: "AC-123",
      }),
    };
    const auditService = {
      log: jest.fn().mockResolvedValue(undefined),
    };

    const handlers = new SigningOutcomeHandlers({
      versionRepository,
      documentRepository,
      signatureRepository: {},
      groupSignatureRepository,
      groupDocumentWorkflowRepository,
      auditService,
    });

    const result = await handlers.handle(
      {
        id: "job-1",
        type: "group_finalize",
        userId: "user-1",
        documentId: "doc-1",
        groupId: 1,
        payloadJson: {
          documentVersionId: "version-source",
          firstSignatureId: "sig-1",
        },
        resultJson: null,
      },
      {
        publicUrl: "https://cdn.test/final.pdf",
        accessCode: "AC-123",
        signedFileHash: "hash-final",
        auditTrailUrl: "https://cdn.test/audit.pdf",
      },
    );

    expect(groupDocumentWorkflowRepository.finalizeGroupOutcomeAtomic).toHaveBeenCalledWith({
      documentId: "doc-1",
      groupId: 1,
      userId: "user-1",
      publicUrl: "https://cdn.test/final.pdf",
      signedFileHash: "hash-final",
      auditTrailUrl: "https://cdn.test/audit.pdf",
      firstSignatureId: "sig-1",
      accessCode: "AC-123",
      expectedSourceVersionId: "version-source",
    });
    expect(versionRepository.create).not.toHaveBeenCalled();
    expect(documentRepository.update).not.toHaveBeenCalled();
    expect(groupSignatureRepository.update).not.toHaveBeenCalled();
    expect(invalidateGroupDocumentMutationCache).toHaveBeenCalledWith(1);
    expect(result).toEqual(expect.objectContaining({
      documentId: "doc-1",
      groupId: 1,
      versionId: "version-final",
      signedFileHash: "hash-final",
      accessCode: "AC-123",
      reusedExistingVersion: false,
    }));
  });

  it("Batch 2C: personal outcome menolak jika currentVersionId dokumen sudah berubah (stale version)", async () => {
    const versionRepository = {
      findMetadataById: jest.fn().mockResolvedValue({ id: "v-old", documentId: "doc-1" }),
      create: jest.fn(),
    };
    const documentRepository = {
      findByIdSimple: jest.fn().mockResolvedValue({
        id: "doc-1",
        status: "draft",
        currentVersionId: "v-newer",
        deletedAt: null,
      }),
      update: jest.fn(),
    };

    const handlers = new SigningOutcomeHandlers({
      versionRepository,
      documentRepository,
      signatureRepository: {},
    });

    await expect(
      handlers.handle(
        {
          id: "job-stale",
          type: "personal",
          userId: "user-1",
          payloadJson: { documentVersionId: "v-old" },
          resultJson: null,
        },
        {
          publicUrl: "https://cdn.test/signed.pdf",
          signedFileHash: "hash-1",
        },
      ),
    ).rejects.toThrow("Versi dokumen sumber sudah berubah");
    expect(versionRepository.create).not.toHaveBeenCalled();
  });

  it("Batch 2C: personal outcome menolak jika dokumen telah dihapus atau diarsipkan", async () => {
    const versionRepository = {
      findMetadataById: jest.fn().mockResolvedValue({ id: "v-1", documentId: "doc-1" }),
      create: jest.fn(),
    };
    const documentRepository = {
      findByIdSimple: jest.fn().mockResolvedValue({
        id: "doc-1",
        status: "archived",
        currentVersionId: "v-1",
        deletedAt: null,
      }),
      update: jest.fn(),
    };

    const handlers = new SigningOutcomeHandlers({
      versionRepository,
      documentRepository,
      signatureRepository: {},
    });

    await expect(
      handlers.handle(
        {
          id: "job-archived",
          type: "personal",
          userId: "user-1",
          payloadJson: { documentVersionId: "v-1" },
          resultJson: null,
        },
        {
          publicUrl: "https://cdn.test/signed.pdf",
          signedFileHash: "hash-1",
        },
      ),
    ).rejects.toThrow("tidak dapat difinalisasi");
    expect(versionRepository.create).not.toHaveBeenCalled();
  });

  it("Batch 2C: group_finalize fallback non-atomik menolak jika currentVersionId sudah berubah", async () => {
    const versionRepository = {
      findMetadataById: jest.fn(),
      create: jest.fn(),
    };
    const documentRepository = {
      findByIdSimple: jest.fn().mockResolvedValue({
        id: "doc-1",
        status: "pending",
        currentVersionId: "v-newer",
        deletedAt: null,
      }),
      update: jest.fn(),
    };

    const handlers = new SigningOutcomeHandlers({
      versionRepository,
      documentRepository,
      signatureRepository: {},
    });

    await expect(
      handlers.handle(
        {
          id: "job-group-stale",
          type: "group_finalize",
          userId: "user-1",
          documentId: "doc-1",
          groupId: 1,
          payloadJson: { documentVersionId: "v-old" },
          resultJson: null,
        },
        {
          publicUrl: "https://cdn.test/final.pdf",
          signedFileHash: "hash-final",
        },
      ),
    ).rejects.toThrow("Versi dokumen sumber sudah berubah");
    expect(versionRepository.create).not.toHaveBeenCalled();
  });
});
