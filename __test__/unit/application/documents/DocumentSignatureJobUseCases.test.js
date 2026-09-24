import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { DocumentSignatureJobUseCases } from "../../../../src/application/documents/DocumentSignatureJobUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";

describe("DocumentSignatureJobUseCases", () => {
  let useCases;
  let mockSigningJobService;
  let mockSignatureRepository;

  const mockUserId = "user-123";
  const mockDocument = { id: "doc-456" };
  const mockDocumentVersion = { id: "ver-789" };

  beforeEach(() => {
    mockSigningJobService = {
      findByIdempotencyKey: jest.fn(),
      enqueueJob: jest.fn(),
    };
    mockSignatureRepository = {
      deleteManyByIds: jest.fn(),
    };

    useCases = new DocumentSignatureJobUseCases({
      signingJobService: mockSigningJobService,
      signatureRepository: mockSignatureRepository,
    });
  });

  describe("resolveExistingPersonalSigningJob", () => {
    it("Happy Path: berhasil mengembalikan existing job jika idempotency key dan payload cocok", async () => {
      // Arrange
      const idempotencyKey = "idem-key-123";
      const incomingSigs = [{ id: "sig-1" }];
      const incomingOptions = { auditTrailMode: "embedded" };

      const fingerprint = useCases._buildPersonalFingerprintForRequest({
        document: mockDocument,
        documentVersionId: mockDocumentVersion.id,
        signatures: incomingSigs,
        options: incomingOptions,
      });

      mockSigningJobService.findByIdempotencyKey.mockResolvedValue({
        id: "job-001",
        status: "PROCESSING",
        type: "personal",
        documentId: mockDocument.id,
        payloadFingerprint: fingerprint,
      });

      // Act
      const result = await useCases.resolveExistingPersonalSigningJob({
        userId: mockUserId,
        document: mockDocument,
        documentVersionId: mockDocumentVersion.id,
        signatures: incomingSigs,
        options: incomingOptions,
        idempotencyKey,
      });

      // Assert
      expect(result).toEqual({
        jobId: "job-001",
        status: "PROCESSING",
        reused: true,
        mode: "job",
      });
    });

    it("Boundary Case: mengembalikan null jika idempotencyKey tidak diberikan", async () => {
      // Act
      const result = await useCases.resolveExistingPersonalSigningJob({
        userId: mockUserId,
        document: mockDocument,
        idempotencyKey: null,
      });

      // Assert
      expect(result).toBeNull();
      expect(mockSigningJobService.findByIdempotencyKey).not.toHaveBeenCalled();
    });

    it("Boundary Case: mengembalikan null jika job belum pernah di-submit", async () => {
      // Arrange
      mockSigningJobService.findByIdempotencyKey.mockResolvedValue(null);

      // Act
      const result = await useCases.resolveExistingPersonalSigningJob({
        userId: mockUserId,
        document: mockDocument,
        idempotencyKey: "new-key",
      });

      // Assert
      expect(result).toBeNull();
    });

    it("Negative Path: melempar Conflict jika Idempotency-Key dipakai untuk tipe atau dokumen berbeda", async () => {
      // Arrange
      mockSigningJobService.findByIdempotencyKey.mockResolvedValue({
        id: "job-different",
        type: "group", // different type
        documentId: mockDocument.id,
      });

      // Act & Assert
      await expect(
        useCases.resolveExistingPersonalSigningJob({
          userId: mockUserId,
          document: mockDocument,
          idempotencyKey: "reused-key",
        })
      ).rejects.toThrow(CommonError);
    });

    it("Negative Path: melempar Conflict jika Idempotency-Key sama tapi payload berbeda (fingerprint mismatch)", async () => {
      // Arrange
      mockSigningJobService.findByIdempotencyKey.mockResolvedValue({
        id: "job-001",
        status: "PROCESSING",
        type: "personal",
        documentId: mockDocument.id,
        payloadFingerprint: "fingerprint-aaa-111",
      });

      // Act & Assert
      await expect(
        useCases.resolveExistingPersonalSigningJob({
          userId: mockUserId,
          document: mockDocument,
          documentVersionId: mockDocumentVersion.id,
          signatures: [{ id: "sig-different" }],
          idempotencyKey: "reused-key",
        })
      ).rejects.toThrow("Idempotency-Key sudah pernah dipakai untuk payload yang berbeda");
    });
  });

  describe("enqueuePersonalSigningJob", () => {
    it("Happy Path: berhasil meng-enqueue personal signing job dengan payload yang dipersiapkan", async () => {
      // Arrange
      const signaturesForPdf = [
        {
          id: "sig-1",
          signatureImageUrl: "https://b2.storage/sig.png",
          pageNumber: 1,
          positionX: 100,
          positionY: 200,
          width: 150,
          height: 50,
          method: "canvas",
          category: "signing",
          signerName: "Budi",
          signerEmail: "budi@test.com",
          ipAddress: "127.0.0.1",
          signedAt: new Date(),
        },
      ];

      mockSigningJobService.enqueueJob.mockResolvedValue({
        jobId: "job-new-123",
        status: "QUEUED",
        reused: false,
      });

      // Act
      const result = await useCases.enqueuePersonalSigningJob({
        userId: mockUserId,
        document: mockDocument,
        documentVersion: mockDocumentVersion,
        signaturesForPdf,
        firstSignatureId: "sig-1",
        verificationUrl: "https://app.test/verify/123",
        options: { displayQrCode: true, auditTrailMode: "embedded" },
        idempotencyKey: "idem-key-999",
      });

      // Assert
      expect(mockSigningJobService.enqueueJob).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "personal",
          userId: mockUserId,
          documentId: mockDocument.id,
          idempotencyKey: "idem-key-999",
        })
      );
      expect(result).toEqual({
        jobId: "job-new-123",
        status: "QUEUED",
        reused: false,
        mode: "job",
      });
    });

    it("Negative Path: melempar InternalServerError jika signingJobService belum di-inject", async () => {
      // Arrange
      const unconfigured = new DocumentSignatureJobUseCases({ signingJobService: null });

      // Act & Assert
      await expect(
        unconfigured.enqueuePersonalSigningJob({
          userId: mockUserId,
          document: mockDocument,
          idempotencyKey: "idem-key",
        })
      ).rejects.toThrow("signingJobService tidak di-inject");
    });

    it("Negative Path: melempar BadRequest jika idempotencyKey tidak disertakan", async () => {
      // Act & Assert
      await expect(
        useCases.enqueuePersonalSigningJob({
          userId: mockUserId,
          document: mockDocument,
          documentVersion: mockDocumentVersion,
          signaturesForPdf: [],
          idempotencyKey: null,
        })
      ).rejects.toThrow("Header 'Idempotency-Key' wajib diisi");
    });
  });

  describe("cleanupPersonalSignatureRowsAfterJobRace", () => {
    it("Happy Path: menghapus record signature yang dibuat jika kalah dalam race condition", async () => {
      // Arrange
      const createdSignatures = [{ id: "sig-orph-1" }, { id: "sig-orph-2" }];
      mockSignatureRepository.deleteManyByIds.mockResolvedValue({ count: 2 });

      // Act
      await useCases.cleanupPersonalSignatureRowsAfterJobRace(createdSignatures);

      // Assert
      expect(mockSignatureRepository.deleteManyByIds).toHaveBeenCalledWith([
        "sig-orph-1",
        "sig-orph-2",
      ]);
    });

    it("Boundary Case: menangani kegagalan delete secara aman tanpa melempar exception ke luar", async () => {
      // Arrange
      mockSignatureRepository.deleteManyByIds.mockRejectedValue(new Error("DB timeout"));

      // Act & Assert (should not throw)
      await expect(
        useCases.cleanupPersonalSignatureRowsAfterJobRace([{ id: "sig-1" }])
      ).resolves.not.toThrow();
    });
  });
});
