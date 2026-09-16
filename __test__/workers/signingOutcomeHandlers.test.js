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
});
