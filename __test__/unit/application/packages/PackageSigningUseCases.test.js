import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { PackageSigningUseCases } from "../../../../src/application/packages/PackageSigningUseCases.js";
import { DOCUMENT_LIMITS } from "../../../../src/config/constants.js";

// Mock AuditTrailUploader
jest.mock("../../../../src/infrastructure/pdf/AuditTrailUploader.js", () => {
  return {
    AuditTrailUploader: jest.fn().mockImplementation(() => ({
      upload: jest.fn().mockResolvedValue("https://b2.com/audit-trail.pdf"),
    })),
  };
});

describe("PackageSigningUseCases Unit Tests", () => {
  let packageRepository;
  let versionRepository;
  let pdfService;
  let auditService;
  let userService;
  let fileStorage;
  let hasher;
  let signingJobUseCases;
  let invalidatePkgsListCache;
  let invalidateDocsListCacheForUser;
  let getPackageDetails;
  let useCases;

  const mockUserId = "user-123";
  const mockPackageId = "pkg-456";

  beforeEach(() => {
    jest.clearAllMocks();

    packageRepository = {
      updatePackageStatus: jest.fn().mockResolvedValue(),
      updateSignature: jest.fn().mockResolvedValue(),
      finalizePackageItemDb: jest.fn().mockResolvedValue(),
      deleteSignaturesByIds: jest.fn().mockResolvedValue(),
    };

    versionRepository = {
      countByDocumentId: jest.fn().mockResolvedValue(1),
    };

    pdfService = {
      generateSignedPdf: jest.fn(),
    };

    auditService = {
      log: jest.fn().mockResolvedValue(),
    };

    userService = {
      findById: jest.fn().mockResolvedValue({ id: mockUserId, name: "Budi", email: "budi@test.com" }),
    };

    fileStorage = {};

    hasher = {
      sha256Hex: jest.fn().mockReturnValue("hash-signed-pdf-123"),
    };

    signingJobUseCases = {
      buildAlreadyCompletedPackageResponse: jest.fn(),
      shouldEnqueueJob: jest.fn().mockReturnValue(false),
      resolveExistingPackageSigningJob: jest.fn().mockResolvedValue(null),
      cleanupPartialFailurePackageSignatures: jest.fn().mockResolvedValue(),
      enqueuePackageSigningJob: jest.fn(),
      createPackageSignaturesOrThrow: jest.fn(),
    };

    invalidatePkgsListCache = jest.fn().mockResolvedValue();
    invalidateDocsListCacheForUser = jest.fn().mockResolvedValue();
    getPackageDetails = jest.fn();

    useCases = new PackageSigningUseCases({
      packageRepository,
      versionRepository,
      pdfService,
      auditService,
      userService,
      fileStorage,
      hasher,
      signingJobUseCases,
      invalidatePkgsListCache,
      invalidateDocsListCacheForUser,
      getPackageDetails,
    });
  });

  describe("Constructor", () => {
    it("melempar InternalServerError jika dependency wajib tidak lengkap", () => {
      expect(() => new PackageSigningUseCases({})).toThrow(
        "PackageSigningUseCases: semua dependency wajib diberikan."
      );
    });
  });

  describe("signPackage (Job Path)", () => {
    it("Idempotent Guard: mengembalikan response already completed jika status paket completed", async () => {
      // Arrange
      const completedPkg = { id: mockPackageId, status: "completed" };
      getPackageDetails.mockResolvedValue(completedPkg);
      const expectedResponse = { packageId: mockPackageId, status: "completed", alreadySigned: true };
      signingJobUseCases.buildAlreadyCompletedPackageResponse.mockReturnValue(expectedResponse);

      // Act
      const result = await useCases.signPackage(mockPackageId, mockUserId, []);

      // Assert
      expect(signingJobUseCases.buildAlreadyCompletedPackageResponse).toHaveBeenCalledWith(
        mockPackageId,
        completedPkg
      );
      expect(result).toEqual(expectedResponse);
    });

    it("Reused Job: mengembalikan existing job response jika idempotency key sudah ada", async () => {
      // Arrange
      const pkg = { id: mockPackageId, status: "pending", documents: [] };
      getPackageDetails.mockResolvedValue(pkg);
      signingJobUseCases.shouldEnqueueJob.mockReturnValue(true);

      const existingJob = { jobId: "job-reused-1", status: "processing", reused: true, mode: "job" };
      signingJobUseCases.resolveExistingPackageSigningJob.mockResolvedValue(existingJob);

      // Act
      const result = await useCases.signPackage(
        mockPackageId,
        mockUserId,
        [],
        "127.0.0.1",
        null,
        "embedded",
        { idempotencyKey: "idem-1" }
      );

      // Assert
      expect(result).toEqual(existingJob);
    });

    it("Happy Path: berhasil mengantrekan signing job saat job mode aktif", async () => {
      // Arrange
      const pkg = { id: mockPackageId, status: "pending", documents: [{ id: "pdoc-1" }] };
      getPackageDetails.mockResolvedValue(pkg);
      signingJobUseCases.shouldEnqueueJob.mockReturnValue(true);
      signingJobUseCases.resolveExistingPackageSigningJob.mockResolvedValue(null);

      const expectedJob = { jobId: "job-new-1", status: "queued", reused: false, mode: "job" };
      signingJobUseCases.enqueuePackageSigningJob.mockResolvedValue(expectedJob);

      // Act
      const result = await useCases.signPackage(
        mockPackageId,
        mockUserId,
        [{ packageDocId: "pdoc-1" }],
        "127.0.0.1",
        null,
        "embedded",
        { idempotencyKey: "idem-key-99" }
      );

      // Assert
      expect(signingJobUseCases.cleanupPartialFailurePackageSignatures).toHaveBeenCalledWith(pkg);
      expect(signingJobUseCases.enqueuePackageSigningJob).toHaveBeenCalled();
      expect(result).toEqual(expectedJob);
    });

    it("Negative Path: melempar NotFound jika user tidak ditemukan di database", async () => {
      // Arrange
      const pkg = { id: mockPackageId, status: "pending", documents: [] };
      getPackageDetails.mockResolvedValue(pkg);
      signingJobUseCases.shouldEnqueueJob.mockReturnValue(true);
      userService.findById.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.signPackage(mockPackageId, mockUserId, [], "127.0.0.1")
      ).rejects.toThrow("User tidak ditemukan.");
    });
  });

  describe("signPackage (Sync Legacy Path)", () => {
    const mockPkg = {
      id: mockPackageId,
      status: "pending",
      documents: [
        {
          id: "pdoc-1",
          packageId: mockPackageId,
          docVersion: {
            id: "v-1",
            document: { id: "doc-1", title: "Kontrak.pdf", status: "pending" },
          },
        },
      ],
    };

    const signaturesPayload = [
      {
        packageDocId: "pdoc-1",
        signatureImageUrl: "https://b2.com/sig.png",
        pageNumber: 1,
        positionX: 50,
        positionY: 100,
        width: 100,
        height: 50,
      },
    ];

    it("Happy Path: berhasil menandatangani seluruh dokumen dalam paket dan update status completed", async () => {
      // Arrange
      getPackageDetails.mockResolvedValue(mockPkg);
      signingJobUseCases.shouldEnqueueJob.mockReturnValue(false);

      signingJobUseCases.createPackageSignaturesOrThrow.mockResolvedValue([
        { id: "sig-created-1" },
      ]);

      pdfService.generateSignedPdf.mockResolvedValue({
        signedFileBuffer: Buffer.from("signed-pdf-bytes"),
        publicUrl: "https://b2.com/signed-doc1.pdf",
        accessCode: "ACC-123",
        auditTrailBuffer: Buffer.from("audit-bytes"),
      });

      // Act
      const result = await useCases.signPackage(
        mockPackageId,
        mockUserId,
        signaturesPayload,
        "127.0.0.1"
      );

      // Assert
      expect(result.status).toBe("completed");
      expect(result.success).toEqual(["doc-1"]);
      expect(result.failed).toEqual([]);
      expect(packageRepository.updatePackageStatus).toHaveBeenCalledWith(mockPackageId, "completed");
      expect(packageRepository.updateSignature).toHaveBeenCalledWith("sig-created-1", {
        accessCode: "ACC-123",
      });
      expect(packageRepository.finalizePackageItemDb).toHaveBeenCalledWith({
        packageId: mockPackageId,
        documentId: "doc-1",
        oldVersionId: "v-1",
        packageDocumentId: "pdoc-1",
        newVersionData: expect.objectContaining({
          userId: mockUserId,
          url: "https://b2.com/signed-doc1.pdf",
          hash: "hash-signed-pdf-123",
        }),
        signedFileUrl: "https://b2.com/signed-doc1.pdf",
        accessCode: "ACC-123",
        signatureIds: ["sig-created-1"],
      });
      expect(auditService.log).toHaveBeenCalledWith(
        "SIGN_PACKAGE",
        mockUserId,
        mockPackageId,
        "Menandatangani paket dokumen secara bulk.",
        null
      );
      expect(invalidatePkgsListCache).toHaveBeenCalledWith(mockUserId);
      expect(invalidateDocsListCacheForUser).toHaveBeenCalledWith(mockUserId);
    });

    it("Skip Completed Document: melewati dokumen yang sudah completed tanpa me-render ulang", async () => {
      // Arrange
      const pkgWithCompleted = {
        id: mockPackageId,
        status: "partial_failure",
        documents: [
          {
            id: "pdoc-1",
            docVersion: {
              id: "v-1",
              document: { id: "doc-1", title: "Completed.pdf", status: "completed" },
            },
          },
        ],
      };
      getPackageDetails.mockResolvedValue(pkgWithCompleted);
      signingJobUseCases.shouldEnqueueJob.mockReturnValue(false);

      // Act
      const result = await useCases.signPackage(
        mockPackageId,
        mockUserId,
        signaturesPayload,
        "127.0.0.1"
      );

      // Assert
      expect(result.success).toEqual(["doc-1"]);
      expect(pdfService.generateSignedPdf).not.toHaveBeenCalled();
    });

    it("Revision Limit Exceeded: mencatat kegagalan jika revisi dokumen sudah melebihi batas", async () => {
      // Arrange
      getPackageDetails.mockResolvedValue(mockPkg);
      signingJobUseCases.shouldEnqueueJob.mockReturnValue(false);
      versionRepository.countByDocumentId.mockResolvedValue(DOCUMENT_LIMITS.MAX_VERSION_LIMIT);

      // Act
      const result = await useCases.signPackage(
        mockPackageId,
        mockUserId,
        signaturesPayload,
        "127.0.0.1"
      );

      // Assert
      expect(result.status).toBe("partial_failure");
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0].documentId).toBe("doc-1");
      expect(result.failed[0].error).toContain('Batas revisi "Kontrak.pdf" tercapai.');
      expect(packageRepository.updatePackageStatus).toHaveBeenCalledWith(mockPackageId, "partial_failure");
    });

    it("Missing Signature Payload: mencatat kegagalan jika signature untuk dokumen tidak ada", async () => {
      // Arrange
      getPackageDetails.mockResolvedValue(mockPkg);
      signingJobUseCases.shouldEnqueueJob.mockReturnValue(false);

      // Act: payload tidak memiliki packageDocId yang cocok
      const result = await useCases.signPackage(
        mockPackageId,
        mockUserId,
        [{ packageDocId: "different-pdoc-999" }],
        "127.0.0.1"
      );

      // Assert
      expect(result.status).toBe("partial_failure");
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0].error).toBe("Konfigurasi tanda tangan tidak ditemukan.");
    });

    it("PDF Error Rollback: melakukan rollback delete signatures jika proses rendering PDF gagal", async () => {
      // Arrange
      getPackageDetails.mockResolvedValue(mockPkg);
      signingJobUseCases.shouldEnqueueJob.mockReturnValue(false);
      signingJobUseCases.createPackageSignaturesOrThrow.mockResolvedValue([
        { id: "sig-created-rollback-1" },
      ]);
      pdfService.generateSignedPdf.mockRejectedValue(new Error("Font error in PDF"));

      // Act
      const result = await useCases.signPackage(
        mockPackageId,
        mockUserId,
        signaturesPayload,
        "127.0.0.1"
      );

      // Assert
      expect(result.status).toBe("partial_failure");
      expect(result.failed[0].error).toBe("Font error in PDF");
      expect(packageRepository.deleteSignaturesByIds).toHaveBeenCalledWith(["sig-created-rollback-1"]);
    });
  });
});
