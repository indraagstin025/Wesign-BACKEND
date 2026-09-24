import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { PackageSigningJobUseCases } from "../../../../src/application/packages/PackageSigningJobUseCases.js";
import { DOCUMENT_LIMITS } from "../../../../src/config/constants.js";

describe("PackageSigningJobUseCases Unit Tests", () => {
  let packageRepository;
  let versionRepository;
  let signingJobService;
  let useCases;

  const mockUserId = "user-123";
  const mockPackageId = "pkg-456";

  beforeEach(() => {
    jest.clearAllMocks();

    packageRepository = {
      createPackageSignatures: jest.fn(),
      deleteSignaturesByIds: jest.fn().mockResolvedValue(),
      updatePackageStatus: jest.fn().mockResolvedValue(),
    };

    versionRepository = {
      countByDocumentId: jest.fn().mockResolvedValue(1),
    };

    signingJobService = {
      findByIdempotencyKey: jest.fn(),
      enqueueJob: jest.fn(),
    };

    useCases = new PackageSigningJobUseCases({
      packageRepository,
      versionRepository,
      signingJobService,
    });
  });

  describe("Constructor", () => {
    it("melempar InternalServerError jika packageRepository atau versionRepository tidak ada", () => {
      expect(() => new PackageSigningJobUseCases({})).toThrow(
        "PackageSigningJobUseCases: packageRepository dan versionRepository wajib diberikan."
      );
    });
  });

  describe("createPackageSignaturesOrThrow", () => {
    it("Happy Path: berhasil mengembalikan daftar tanda tangan yang dibuat", async () => {
      const sigsToCreate = [{ packageDocumentId: "pdoc-1" }, { packageDocumentId: "pdoc-2" }];
      const created = [{ id: "sig-1" }, { id: "sig-2" }];
      packageRepository.createPackageSignatures.mockResolvedValue(created);

      const result = await useCases.createPackageSignaturesOrThrow(sigsToCreate, "Doc A");

      expect(result).toEqual(created);
    });

    it("Negative Path: melakukan rollback delete dan melempar DatabaseError jika jumlah signature tidak sesuai", async () => {
      const sigsToCreate = [{ packageDocumentId: "pdoc-1" }, { packageDocumentId: "pdoc-2" }];
      const partialCreated = [{ id: "sig-1" }]; // Kurang 1
      packageRepository.createPackageSignatures.mockResolvedValue(partialCreated);

      await expect(
        useCases.createPackageSignaturesOrThrow(sigsToCreate, "Doc A")
      ).rejects.toThrow("Jumlah tanda tangan paket yang dibuat tidak sesuai untuk Doc A.");

      expect(packageRepository.deleteSignaturesByIds).toHaveBeenCalledWith(["sig-1"]);
    });
  });

  describe("buildAlreadyCompletedPackageResponse", () => {
    it("Happy Path: mengembalikan response idempotent completed package", () => {
      const pkg = {
        documents: [
          { docVersion: { document: { id: "doc-1" } } },
          { docVersion: { document: { id: "doc-2" } } },
        ],
      };

      const result = useCases.buildAlreadyCompletedPackageResponse(mockPackageId, pkg);

      expect(result).toEqual({
        packageId: mockPackageId,
        status: "completed",
        success: ["doc-1", "doc-2"],
        failed: [],
        alreadySigned: true,
      });
    });
  });

  describe("resolveExistingPackageSigningJob", () => {
    it("Happy Path: mengembalikan job jika key idempotent sudah ada untuk package yang sama", async () => {
      signingJobService.findByIdempotencyKey.mockResolvedValue({
        id: "job-existing-1",
        status: "processing",
        type: "package",
        packageId: mockPackageId,
      });

      const result = await useCases.resolveExistingPackageSigningJob({
        userId: mockUserId,
        packageId: mockPackageId,
        idempotencyKey: "idem-key-1",
      });

      expect(result).toEqual({
        jobId: "job-existing-1",
        status: "processing",
        reused: true,
        mode: "job",
      });
    });

    it("Conflict Check: melempar Conflict jika idempotency key dipakai untuk resource berbeda", async () => {
      signingJobService.findByIdempotencyKey.mockResolvedValue({
        id: "job-existing-2",
        type: "package",
        packageId: "different-pkg-999",
      });

      await expect(
        useCases.resolveExistingPackageSigningJob({
          userId: mockUserId,
          packageId: mockPackageId,
          idempotencyKey: "idem-key-conflict",
        })
      ).rejects.toThrow("Idempotency-Key sudah pernah dipakai untuk request yang berbeda.");
    });

    it("Boundary Case: mengembalikan null jika idempotencyKey kosong atau job tidak ditemukan", async () => {
      expect(await useCases.resolveExistingPackageSigningJob({ userId: mockUserId })).toBeNull();

      signingJobService.findByIdempotencyKey.mockResolvedValue(null);
      expect(
        await useCases.resolveExistingPackageSigningJob({
          userId: mockUserId,
          packageId: mockPackageId,
          idempotencyKey: "new-key",
        })
      ).toBeNull();
    });
  });

  describe("cleanupPartialFailurePackageSignatures", () => {
    it("Happy Path: membersihkan signature lama dari dokumen yang belum completed saat retry", async () => {
      const pkg = {
        status: "partial_failure",
        documents: [
          {
            docVersion: { document: { status: "pending" } },
            signatures: [{ id: "old-sig-1" }],
          },
          {
            docVersion: { document: { status: "completed" } },
            signatures: [{ id: "completed-sig-2" }],
          },
        ],
      };

      await useCases.cleanupPartialFailurePackageSignatures(pkg);

      expect(packageRepository.deleteSignaturesByIds).toHaveBeenCalledWith(["old-sig-1"]);
      expect(packageRepository.deleteSignaturesByIds).not.toHaveBeenCalledWith(["completed-sig-2"]);
    });

    it("Boundary Case: tidak melakukan apa-apa jika status package bukan partial_failure", async () => {
      const pkg = { status: "pending", documents: [] };
      await useCases.cleanupPartialFailurePackageSignatures(pkg);
      expect(packageRepository.deleteSignaturesByIds).not.toHaveBeenCalled();
    });
  });

  describe("assertPackageSigningJobReady", () => {
    it("Negative Path: melempar InternalServerError jika signingJobService null", () => {
      const useCasesNoService = new PackageSigningJobUseCases({
        packageRepository,
        versionRepository,
        signingJobService: null,
      });

      expect(() => useCasesNoService.assertPackageSigningJobReady("key-1")).toThrow(
        "signingJobService tidak di-inject; tidak bisa enqueue package signing job."
      );
    });

    it("Negative Path: melempar BadRequest jika header idempotencyKey tidak diberikan", () => {
      expect(() => useCases.assertPackageSigningJobReady(null)).toThrow(
        "Header 'Idempotency-Key' wajib diisi untuk submit package signing."
      );
    });
  });

  describe("buildPackageSigningJobItem", () => {
    const mockUser = { name: "Ahmad User", email: "ahmad@test.com" };
    const mockPackageDoc = {
      id: "pdoc-1",
      docVersion: {
        id: "v-1",
        document: { id: "doc-1", title: "Kontrak.pdf", status: "pending" },
      },
    };

    it("Happy Path: berhasil membangun item job dan membuat signature row", async () => {
      const signaturesPayload = [
        {
          packageDocId: "pdoc-1",
          signatureImageUrl: "https://b2.com/sig.png",
          pageNumber: 1,
          positionX: 100,
          positionY: 200,
          width: 80,
          height: 40,
        },
      ];

      packageRepository.createPackageSignatures.mockResolvedValue([{ id: "sig-created-1" }]);

      const result = await useCases.buildPackageSigningJobItem({
        packageDoc: mockPackageDoc,
        signaturesPayload,
        user: mockUser,
        userId: mockUserId,
        userIpAddress: "127.0.0.1",
        auditTrailMode: "embedded",
        signedAt: new Date(),
        versionLimit: 10,
      });

      expect(result).not.toBeNull();
      expect(result.createdSignatureIds).toEqual(["sig-created-1"]);
      expect(result.item.packageDocumentId).toBe("pdoc-1");
      expect(result.item.documentId).toBe("doc-1");
      expect(result.item.firstSignatureId).toBe("sig-created-1");
      expect(result.item.signatures[0].signerName).toBe("Ahmad User");
    });

    it("Skip Completed: mengembalikan null jika dokumen child sudah completed", async () => {
      const completedDoc = {
        ...mockPackageDoc,
        docVersion: { ...mockPackageDoc.docVersion, document: { status: "completed" } },
      };

      const result = await useCases.buildPackageSigningJobItem({
        packageDoc: completedDoc,
        signaturesPayload: [],
        user: mockUser,
        userId: mockUserId,
        versionLimit: 10,
      });

      expect(result).toBeNull();
    });

    it("Revision Limit: melempar RevisionLimitReached jika revisi dokumen mencapai batas", async () => {
      versionRepository.countByDocumentId.mockResolvedValue(DOCUMENT_LIMITS.MAX_VERSION_LIMIT);

      await expect(
        useCases.buildPackageSigningJobItem({
          packageDoc: mockPackageDoc,
          signaturesPayload: [],
          user: mockUser,
          userId: mockUserId,
          versionLimit: DOCUMENT_LIMITS.MAX_VERSION_LIMIT,
        })
      ).rejects.toThrow('Batas revisi "Kontrak.pdf" tercapai.');
    });

    it("Negative Path: melempar BadRequest jika tidak ada konfigurasi signature untuk dokumen", async () => {
      await expect(
        useCases.buildPackageSigningJobItem({
          packageDoc: mockPackageDoc,
          signaturesPayload: [{ packageDocId: "other-pdoc-99" }], // Tidak cocok
          user: mockUser,
          userId: mockUserId,
          versionLimit: 10,
        })
      ).rejects.toThrow('Konfigurasi tanda tangan tidak ditemukan untuk "Kontrak.pdf".');
    });
  });

  describe("enqueuePackageSigningJob", () => {
    const mockUser = { name: "Ahmad User", email: "ahmad@test.com" };
    const mockPkg = {
      id: mockPackageId,
      documents: [
        {
          id: "pdoc-1",
          docVersion: {
            id: "v-1",
            document: { id: "doc-1", title: "Doc A", status: "pending" },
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
        positionY: 50,
        width: 100,
        height: 50,
      },
    ];

    it("Happy Path: berhasil mengantrekan package signing job", async () => {
      packageRepository.createPackageSignatures.mockResolvedValue([{ id: "sig-1" }]);
      signingJobService.enqueueJob.mockResolvedValue({
        jobId: "job-100",
        status: "queued",
        reused: false,
      });

      const result = await useCases.enqueuePackageSigningJob({
        pkg: mockPkg,
        userId: mockUserId,
        user: mockUser,
        signaturesPayload,
        userIpAddress: "127.0.0.1",
        auditTrailMode: "embedded",
        idempotencyKey: "idem-key-100",
        invalidatePkgsListCache: jest.fn(),
      });

      expect(result).toEqual({
        jobId: "job-100",
        status: "queued",
        reused: false,
        mode: "job",
      });
      expect(packageRepository.deleteSignaturesByIds).not.toHaveBeenCalled();
    });

    it("Race Condition / Reused: membersihkan signature orphan saat enqueue mengembalikan reused=true", async () => {
      packageRepository.createPackageSignatures.mockResolvedValue([{ id: "sig-orphan-1" }]);
      signingJobService.enqueueJob.mockResolvedValue({
        jobId: "job-prev-winner",
        status: "processing",
        reused: true,
      });

      const result = await useCases.enqueuePackageSigningJob({
        pkg: mockPkg,
        userId: mockUserId,
        user: mockUser,
        signaturesPayload,
        userIpAddress: "127.0.0.1",
        auditTrailMode: "embedded",
        idempotencyKey: "idem-race-key",
        invalidatePkgsListCache: jest.fn(),
      });

      expect(result.reused).toBe(true);
      expect(packageRepository.deleteSignaturesByIds).toHaveBeenCalledWith(["sig-orphan-1"]);
    });

    it("Rollback / Clean up: membersihkan semua signature yang sempat dibuat jika proses enqueue gagal", async () => {
      packageRepository.createPackageSignatures.mockResolvedValue([{ id: "sig-temp-1" }]);
      signingJobService.enqueueJob.mockRejectedValue(new Error("Redis Queue Down"));

      await expect(
        useCases.enqueuePackageSigningJob({
          pkg: mockPkg,
          userId: mockUserId,
          user: mockUser,
          signaturesPayload,
          userIpAddress: "127.0.0.1",
          auditTrailMode: "embedded",
          idempotencyKey: "idem-fail-key",
          invalidatePkgsListCache: jest.fn(),
        })
      ).rejects.toThrow("Redis Queue Down");

      expect(packageRepository.deleteSignaturesByIds).toHaveBeenCalledWith(["sig-temp-1"]);
    });
  });
});
