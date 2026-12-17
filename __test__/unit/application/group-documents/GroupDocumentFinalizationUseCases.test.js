import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupDocumentFinalizationUseCases } from "../../../../src/application/group-documents/GroupDocumentFinalizationUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import DocumentError from "../../../../src/errors/DocumentError.js";
import { DOCUMENT_STATUS } from "../../../../src/config/constants.js";

describe("GroupDocumentFinalizationUseCases", () => {
  let useCases;
  let mockContext;

  const mockGroupId = 10;
  const mockDocId = "doc-123";
  const mockUserId = "user-admin-1";
  const mockVersionId = "ver-456";

  beforeEach(() => {
    mockContext = {
      documentRepository: {
        findGroupDocumentById: jest.fn(),
      },
      groupDocumentPolicy: {
        assertCanFinalize: jest.fn().mockResolvedValue(),
      },
      groupDocumentSignerRepository: {
        countPendingSigners: jest.fn(),
        countRejectedSigners: jest.fn(),
      },
      groupSignatureRepository: {
        findAllByVersionId: jest.fn(),
        findFinalAccessCodeByDocumentId: jest.fn().mockResolvedValue("AC-12345"),
      },
      signingJobService: {
        enqueueJob: jest.fn(),
      },
      _invalidateGroupDocumentMutationCache: jest.fn().mockResolvedValue(),
    };

    useCases = new GroupDocumentFinalizationUseCases(mockContext);
  });

  describe("finalizeGroupDocument", () => {
    it("Happy Path: berhasil meng-enqueue finalization job saat semua signer sudah tanda tangan", async () => {
      // Arrange
      const mockDoc = {
        id: mockDocId,
        groupId: mockGroupId,
        currentVersionId: mockVersionId,
        currentVersion: { id: mockVersionId },
        status: DOCUMENT_STATUS.PENDING,
      };
      mockContext.documentRepository.findGroupDocumentById.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.countPendingSigners.mockResolvedValue(0);
      mockContext.groupDocumentSignerRepository.countRejectedSigners.mockResolvedValue(0);

      const mockSignatures = [
        {
          id: "sig-1",
          signerId: "signer-1",
          status: "SIGNED",
          signatureImageUrl: "https://b2.storage/sig1.png",
          signer: { name: "Budi", email: "budi@test.com" },
        },
      ];
      mockContext.groupSignatureRepository.findAllByVersionId.mockResolvedValue(mockSignatures);

      mockContext.signingJobService.enqueueJob.mockResolvedValue({
        jobId: "job-group-fin-1",
        status: "QUEUED",
        reused: false,
      });

      // Act
      const result = await useCases.finalizeGroupDocument(mockGroupId, mockDocId, mockUserId, {
        idempotencyKey: "idem-fin-123",
        auditTrailMode: "embedded",
      });

      // Assert
      expect(mockContext.documentRepository.findGroupDocumentById).toHaveBeenCalledWith(
        mockDocId,
        mockGroupId,
        expect.objectContaining({
          include: expect.objectContaining({
            group: {
              include: {
                admin: { select: { id: true, name: true, email: true } },
              },
            },
          }),
        })
      );
      expect(mockContext.groupDocumentPolicy.assertCanFinalize).toHaveBeenCalledWith(
        mockDoc,
        mockUserId
      );
      expect(mockContext.signingJobService.enqueueJob).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "group_finalize",
          groupId: mockGroupId,
          documentId: mockDocId,
          idempotencyKey: "idem-fin-123",
        })
      );
      expect(mockContext._invalidateGroupDocumentMutationCache).toHaveBeenCalledWith(mockGroupId);
      expect(result).toEqual({
        jobId: "job-group-fin-1",
        status: "QUEUED",
        reused: false,
        mode: "job",
      });
    });

    it("Idempotent Path: mengembalikan alreadyFinalized jika dokumen sudah berstatus COMPLETED", async () => {
      // Arrange
      const mockDoc = {
        id: mockDocId,
        groupId: mockGroupId,
        currentVersionId: mockVersionId,
        currentVersion: { id: mockVersionId, url: "https://b2.storage/final.pdf" },
        status: DOCUMENT_STATUS.COMPLETED,
        signedFileUrl: "https://b2.storage/final.pdf",
      };
      mockContext.documentRepository.findGroupDocumentById.mockResolvedValue(mockDoc);

      // Act
      const result = await useCases.finalizeGroupDocument(mockGroupId, mockDocId, mockUserId, {
        idempotencyKey: "idem-key",
      });

      // Assert
      expect(result.alreadyFinalized).toBe(true);
      expect(result.accessCode).toBe("AC-12345");
      expect(mockContext.signingJobService.enqueueJob).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar NotFound jika dokumen grup tidak ada", async () => {
      // Arrange
      mockContext.documentRepository.findGroupDocumentById.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.finalizeGroupDocument(mockGroupId, mockDocId, mockUserId, {
          idempotencyKey: "idem-1",
        })
      ).rejects.toThrow(DocumentError);
    });

    it("Negative Path: melempar BadRequest jika masih ada penanda tangan yang belum tanda tangan (pendingCount > 0)", async () => {
      // Arrange
      const mockDoc = {
        id: mockDocId,
        groupId: mockGroupId,
        currentVersionId: mockVersionId,
        currentVersion: { id: mockVersionId },
        status: DOCUMENT_STATUS.PENDING,
      };
      mockContext.documentRepository.findGroupDocumentById.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.countPendingSigners.mockResolvedValue(2);

      // Act & Assert
      await expect(
        useCases.finalizeGroupDocument(mockGroupId, mockDocId, mockUserId, {
          idempotencyKey: "idem-1",
        })
      ).rejects.toThrow("Masih ada 2 orang yang belum tanda tangan.");
    });

    it("Negative Path: melempar BadRequest jika ada penanda tangan yang menolak dokumen (rejectedCount > 0)", async () => {
      // Arrange
      const mockDoc = {
        id: mockDocId,
        groupId: mockGroupId,
        currentVersionId: mockVersionId,
        currentVersion: { id: mockVersionId },
        status: DOCUMENT_STATUS.PENDING,
      };
      mockContext.documentRepository.findGroupDocumentById.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.countPendingSigners.mockResolvedValue(0);
      mockContext.groupDocumentSignerRepository.countRejectedSigners.mockResolvedValue(1);

      // Act & Assert
      await expect(
        useCases.finalizeGroupDocument(mockGroupId, mockDocId, mockUserId, {
          idempotencyKey: "idem-1",
        })
      ).rejects.toThrow("ada 1 penanda tangan yang menolak dokumen");
    });

    it("Negative Path: melempar BadRequest jika tidak menyertakan Idempotency-Key", async () => {
      // Arrange
      const mockDoc = {
        id: mockDocId,
        groupId: mockGroupId,
        currentVersionId: mockVersionId,
        currentVersion: { id: mockVersionId },
        status: DOCUMENT_STATUS.PENDING,
      };
      mockContext.documentRepository.findGroupDocumentById.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.countPendingSigners.mockResolvedValue(0);
      mockContext.groupDocumentSignerRepository.countRejectedSigners.mockResolvedValue(0);
      mockContext.groupSignatureRepository.findAllByVersionId.mockResolvedValue([
        { id: "sig-1", signerId: "s1", status: "SIGNED" },
      ]);

      // Act & Assert (idempotencyKey is null)
      await expect(
        useCases.finalizeGroupDocument(mockGroupId, mockDocId, mockUserId, {
          idempotencyKey: null,
        })
      ).rejects.toThrow("Header 'Idempotency-Key' wajib diisi");
    });
  });
});
