/**
 * Unit Tests for PackageService (Phase 1 rewrite — post Phase 0 cleanup)
 *
 * @file packageService.test.js
 *
 * Phase 0 menghapus fitur Premium. Test lama bergantung pada
 * `userService.isUserPremium`, `PaymentError.PremiumRequired`, limit dinamis
 * (3 / 20 dokumen per paket), dan method verifikasi yang tidak pernah
 * diimplementasi di source (`getPackageSignatureVerificationDetails`,
 * `unlockVerification`, `verifyUploadedPackageFile`). Test ini ditulis ulang
 * agar sesuai dengan API `PackageService` saat ini.
 *
 * Scope test:
 *  - constructor: validasi DI wajib
 *  - createPackage: bundle existing Document menjadi Package
 *  - createPackageMultiUpload: upload bulk + dedup hash in-batch + cleanup orphan
 *  - getPackageDetails
 *  - signPackage: bulk sign seluruh dokumen dalam paket
 *  - deletePackage: strict-auth owner only + cleanup best-effort
 */

import { jest } from "@jest/globals";
import { PackageService } from "../../src/services/packageService.js";
import { DOCUMENT_LIMITS } from "../../src/config/constants.js";

describe("PackageService", () => {
  let service;
  let mockPackageRepository;
  let mockDocumentRepository;
  let mockVersionRepository;
  let mockPdfService;
  let mockAuditService;
  let mockUserService;
  let mockFileStorage;
  let mockUploadPipeline;

  beforeEach(() => {
    mockPackageRepository = {
      createPackageWithDocuments: jest.fn(),
      findPackageById: jest.fn(),
      findAllPackages: jest.fn(),
      createPackageSignatures: jest.fn(),
      deleteSignaturesByIds: jest.fn(),
      finalizePackageItemDb: jest.fn(),
      updateSignature: jest.fn(),
      updatePackageDocumentVersion: jest.fn(),
      updatePackageStatus: jest.fn(),
      updatePackage: jest.fn(),
      deletePackage: jest.fn(),
    };

    mockDocumentRepository = {
      findById: jest.fn(),
      update: jest.fn(),
      deleteById: jest.fn(),
      createWithFirstVersion: jest.fn(),
    };

    mockVersionRepository = {
      create: jest.fn(),
      countByDocumentId: jest.fn(),
      findMetadataById: jest.fn(),
      findStorageUrlsByDocumentId: jest.fn(),
    };

    mockPdfService = {
      generateSignedPdf: jest.fn(),
    };

    mockAuditService = {
      log: jest.fn(),
    };

    mockUserService = {
      findById: jest.fn(),
    };

    mockFileStorage = {
      uploadFile: jest.fn(),
      uploadDocument: jest.fn(),
      deleteFile: jest.fn(),
      getSignedUrl: jest.fn(),
    };

    mockUploadPipeline = {
      upload: jest.fn(async (_uid, file) => ({
        hash: `hash-${file.originalname}`,
        filePath: `uploads/${file.originalname}`,
      })),
    };

    service = new PackageService({
      packageRepository: mockPackageRepository,
      documentRepository: mockDocumentRepository,
      versionRepository: mockVersionRepository,
      pdfService: mockPdfService,
      auditService: mockAuditService,
      userService: mockUserService,
      fileStorage: mockFileStorage,
      uploadPipeline: mockUploadPipeline,
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ==========================================================================
  // CONSTRUCTOR
  // ==========================================================================
  describe("constructor", () => {
    const EXPECTED_MSG =
      "PackageService: Semua Repository dan Service pendukung wajib diberikan.";

    it("Harus throw error jika packageRepository tidak ada", () => {
      expect(() => {
        new PackageService({
          packageRepository: null,
          documentRepository: mockDocumentRepository,
          versionRepository: mockVersionRepository,
          pdfService: mockPdfService,
          auditService: mockAuditService,
          userService: mockUserService,
          fileStorage: mockFileStorage,
        });
      }).toThrow(EXPECTED_MSG);
    });

    it("Harus throw error jika documentRepository tidak ada", () => {
      expect(() => {
        new PackageService({
          packageRepository: mockPackageRepository,
          documentRepository: null,
          versionRepository: mockVersionRepository,
          pdfService: mockPdfService,
          auditService: mockAuditService,
          userService: mockUserService,
          fileStorage: mockFileStorage,
        });
      }).toThrow(EXPECTED_MSG);
    });

    it("Harus throw error jika versionRepository tidak ada", () => {
      expect(() => {
        new PackageService({
          packageRepository: mockPackageRepository,
          documentRepository: mockDocumentRepository,
          versionRepository: null,
          pdfService: mockPdfService,
          auditService: mockAuditService,
          userService: mockUserService,
          fileStorage: mockFileStorage,
        });
      }).toThrow(EXPECTED_MSG);
    });

    it("Harus throw error jika pdfService tidak ada", () => {
      expect(() => {
        new PackageService({
          packageRepository: mockPackageRepository,
          documentRepository: mockDocumentRepository,
          versionRepository: mockVersionRepository,
          pdfService: null,
          auditService: mockAuditService,
          userService: mockUserService,
          fileStorage: mockFileStorage,
        });
      }).toThrow(EXPECTED_MSG);
    });

    it("Harus throw error jika auditService tidak ada", () => {
      expect(() => {
        new PackageService({
          packageRepository: mockPackageRepository,
          documentRepository: mockDocumentRepository,
          versionRepository: mockVersionRepository,
          pdfService: mockPdfService,
          auditService: null,
          userService: mockUserService,
          fileStorage: mockFileStorage,
        });
      }).toThrow(EXPECTED_MSG);
    });

    it("Harus berhasil instantiate jika semua dependency ada", () => {
      const svc = new PackageService({
        packageRepository: mockPackageRepository,
        documentRepository: mockDocumentRepository,
        versionRepository: mockVersionRepository,
        pdfService: mockPdfService,
        auditService: mockAuditService,
        userService: mockUserService,
        fileStorage: mockFileStorage,
      });
      expect(svc).toBeInstanceOf(PackageService);
    });
  });

  // ==========================================================================
  // CREATE PACKAGE (bundle existing docs)
  // ==========================================================================
  describe("createPackage", () => {
    const userId = "user-123";
    const title = "Test Package";

    it("Harus throw BadRequest jika melebihi MAX_PACKAGE_DOCUMENTS", async () => {
      const tooMany = Array.from(
        { length: DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS + 1 },
        (_, i) => `doc-${i + 1}`
      );

      await expect(service.createPackage(userId, title, tooMany)).rejects.toThrow(
        `Maksimal ${DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS} dokumen per paket.`
      );
    });

    it("Harus throw NotFound jika dokumen tidak ditemukan", async () => {
      mockDocumentRepository.findById.mockResolvedValueOnce(null);

      await expect(
        service.createPackage(userId, title, ["doc-404"])
      ).rejects.toThrow();
    });

    it("Harus throw InvalidVersion jika dokumen tidak punya currentVersionId", async () => {
      mockDocumentRepository.findById.mockResolvedValueOnce({
        id: "doc-1",
        userId,
        currentVersionId: null,
        status: "draft",
      });

      await expect(
        service.createPackage(userId, title, ["doc-1"])
      ).rejects.toThrow();
    });

    it("Harus throw BadRequest jika dokumen sudah completed", async () => {
      mockDocumentRepository.findById.mockResolvedValueOnce({
        id: "doc-1",
        userId,
        currentVersionId: "v-1",
        status: "completed",
        title: "Already Done",
      });

      await expect(
        service.createPackage(userId, title, ["doc-1"])
      ).rejects.toThrow(/sudah selesai/);
    });

    it("Harus throw BadRequest jika daftar dokumen kosong", async () => {
      await expect(service.createPackage(userId, title, [])).rejects.toThrow();
    });

    it("Harus berhasil bundle dokumen valid menjadi package", async () => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: "doc-1",
        userId,
        currentVersionId: "v-1",
        status: "draft",
        title: "Valid",
      });
      mockPackageRepository.createPackageWithDocuments.mockResolvedValue({
        id: "pkg-1",
        title,
      });

      const result = await service.createPackage(userId, title, ["doc-1"]);

      expect(mockPackageRepository.createPackageWithDocuments).toHaveBeenCalledWith(
        userId,
        title,
        "General",
        ["v-1"]
      );
      expect(result).toEqual({ id: "pkg-1", title });
    });
  });

  // ==========================================================================
  // CREATE PACKAGE MULTI UPLOAD (bulk upload)
  // ==========================================================================
  describe("createPackageMultiUpload", () => {
    const userId = "user-123";
    const title = "Multi Upload";

    const makeFile = (name, size = 1024, content = name) => ({
      originalname: name,
      size,
      buffer: Buffer.from(content),
      mimetype: "application/pdf",
    });

    beforeEach(() => {
      // Stub _processDocumentUpload — validasi file & hashing diuji terpisah
      // di DocumentAccessGuard.test.js.
      mockUploadPipeline.upload.mockImplementation(async (_uid, f) => ({
        hash: `hash-${f.originalname}`,
        filePath: `uploads/${f.originalname}`,
      }));
    });

    it("Harus throw BadRequest jika melebihi limit", async () => {
      const tooMany = Array.from(
        { length: DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS + 1 },
        (_, i) => makeFile(`f-${i}.pdf`)
      );

      await expect(
        service.createPackageMultiUpload(userId, title, "General", tooMany)
      ).rejects.toThrow(/Terlalu banyak dokumen/);
    });

    it("Harus throw BadRequest jika ada file duplikat hash dalam batch", async () => {
      const files = [
        makeFile("same-a.pdf", 1024, "same-content"),
        makeFile("same-b.pdf", 2048, "same-content"),
      ];

      await expect(
        service.createPackageMultiUpload(userId, title, "General", files)
      ).rejects.toThrow(/duplikat/);
    });

    it("Harus berhasil upload bulk & buat package (full success)", async () => {
      const files = [makeFile("a.pdf"), makeFile("b.pdf")];
      mockDocumentRepository.createWithFirstVersion.mockImplementation(
        async (_uid, name) => ({
          id: `doc-${name}`,
          currentVersionId: `v-${name}`,
        })
      );
      mockPackageRepository.createPackageWithDocuments.mockResolvedValue({
        id: "pkg-1",
      });

      const result = await service.createPackageMultiUpload(
        userId,
        title,
        "General",
        files
      );

      expect(mockDocumentRepository.createWithFirstVersion).toHaveBeenCalledTimes(2);
      expect(mockPackageRepository.createPackageWithDocuments).toHaveBeenCalledWith(
        userId,
        title,
        "General",
        ["v-a.pdf", "v-b.pdf"]
      );
      expect(result.status).toBe("success");
      expect(result.package).toEqual({ id: "pkg-1" });
      expect(result.uploaded).toHaveLength(2);
      expect(result.failed).toHaveLength(0);
    });

    it("Harus partial success jika 1 file gagal DB (file lain tetap tersimpan)", async () => {
      const files = [makeFile("a.pdf"), makeFile("b.pdf")];
      mockDocumentRepository.createWithFirstVersion
        .mockResolvedValueOnce({ id: "doc-a", currentVersionId: "v-a" })
        .mockRejectedValueOnce(new Error("duplicate hash"));
      mockPackageRepository.createPackageWithDocuments.mockResolvedValue({
        id: "pkg-1",
      });

      const result = await service.createPackageMultiUpload(userId, title, "General", files);

      expect(result.status).toBe("partial_success");
      expect(result.uploaded).toHaveLength(1);
      expect(result.uploaded[0].fileName).toBe("a.pdf");
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0].fileName).toBe("b.pdf");
      expect(result.failed[0].reason).toMatch(/duplicate hash/);
      // File "b.pdf" gagal tx → dibersihkan
      expect(mockFileStorage.deleteFile).toHaveBeenCalledWith("uploads/b.pdf");
      // Package tetap dibuat dari file yang sukses
      expect(mockPackageRepository.createPackageWithDocuments).toHaveBeenCalledWith(
        userId, title, "General", ["v-a"]
      );
    });

    it("Harus throw jika SEMUA file gagal (tidak buat package)", async () => {
      const files = [makeFile("a.pdf"), makeFile("b.pdf")];
      mockDocumentRepository.createWithFirstVersion
        .mockRejectedValueOnce(new Error("error 1"))
        .mockRejectedValueOnce(new Error("error 2"));

      await expect(
        service.createPackageMultiUpload(userId, title, "General", files)
      ).rejects.toThrow(/Semua file gagal/);

      expect(mockPackageRepository.createPackageWithDocuments).not.toHaveBeenCalled();
    });

    it("Harus cleanup dokumen + file jika createPackageWithDocuments gagal", async () => {
      const files = [makeFile("a.pdf")];
      mockDocumentRepository.createWithFirstVersion.mockResolvedValue({
        id: "doc-a",
        currentVersionId: "v-a",
      });
      mockPackageRepository.createPackageWithDocuments.mockRejectedValue(
        new Error("package create fail")
      );

      await expect(
        service.createPackageMultiUpload(userId, title, "General", files)
      ).rejects.toThrow("package create fail");

      expect(mockDocumentRepository.update).toHaveBeenCalledWith("doc-a", {
        currentVersionId: null,
      });
      expect(mockDocumentRepository.deleteById).toHaveBeenCalledWith("doc-a");
      expect(mockFileStorage.deleteFile).toHaveBeenCalledWith("uploads/a.pdf");
    });

    it("Harus partial success jika 1 file gagal validasi (encrypted/image-only)", async () => {
      const files = [makeFile("valid.pdf"), makeFile("locked.pdf"), makeFile("scan.pdf")];

      // Spy _processDocumentUpload: valid.pdf sukses, locked.pdf & scan.pdf gagal validasi
      mockUploadPipeline.upload
        .mockResolvedValueOnce({ hash: "hash-valid", filePath: "uploads/valid.pdf" })
        .mockRejectedValueOnce(
          Object.assign(new Error("File PDF terproteksi password tidak diperbolehkan."), {
            errorCode: "ENCRYPTED_FILE_NOT_ALLOWED",
          })
        )
        .mockRejectedValueOnce(
          Object.assign(new Error("PDF hasil scan (Hanya Gambar) ditolak. Butuh Digital PDF."), {
            errorCode: "IMAGE_ONLY_PDF",
          })
        );

      mockDocumentRepository.createWithFirstVersion.mockResolvedValue({
        id: "doc-valid",
        currentVersionId: "v-valid",
      });
      mockPackageRepository.createPackageWithDocuments.mockResolvedValue({
        id: "pkg-1",
      });

      const result = await service.createPackageMultiUpload(userId, title, "General", files);

      expect(result.status).toBe("partial_success");
      expect(result.summary).toEqual({ total: 3, success: 1, failed: 2 });
      expect(result.uploaded[0].fileName).toBe("valid.pdf");
      expect(result.failed).toHaveLength(2);
      expect(result.failed[0].fileName).toBe("locked.pdf");
      expect(result.failed[0].code).toBe("ENCRYPTED_FILE_NOT_ALLOWED");
      expect(result.failed[1].fileName).toBe("scan.pdf");
      expect(result.failed[1].reason).toMatch(/scan/i);
      // Package tetap dibuat dari file valid
      expect(mockPackageRepository.createPackageWithDocuments).toHaveBeenCalledWith(
        userId, title, "General", ["v-valid"]
      );
    });
  });

  // ==========================================================================
  // GET PACKAGE DETAILS
  // ==========================================================================
  describe("getPackageDetails", () => {
    it("Harus return paket dari repository", async () => {
      mockPackageRepository.findPackageById.mockResolvedValue({ id: "pkg-1" });

      const result = await service.getPackageDetails("pkg-1", "user-1");

      expect(mockPackageRepository.findPackageById).toHaveBeenCalledWith(
        "pkg-1",
        "user-1"
      );
      expect(result).toEqual({ id: "pkg-1" });
    });

    it("Harus throw NotFound jika paket tidak ditemukan", async () => {
      mockPackageRepository.findPackageById.mockResolvedValue(null);

      await expect(service.getPackageDetails("pkg-404", "user-1")).rejects.toThrow(
        /tidak ditemukan/
      );
    });
  });

  // ==========================================================================
  // GET ALL PACKAGES
  // ==========================================================================
  describe("getAllPackages", () => {
    it("Harus map hasil repository ke shape ringkas", async () => {
      mockPackageRepository.findAllPackages.mockResolvedValue({
        data: [
          {
            id: "pkg-1",
            title: "A",
            label: "General",
            status: "draft",
            createdAt: new Date("2025-01-01"),
            documentCount: 2,
            signedCount: 1,
            previewDoc: "Doc 1",
          },
        ],
        meta: {
          total: 1,
          page: 1,
          limit: 5,
          totalPages: 1,
        },
      });

      const result = await service.getAllPackages("user-1");

      expect(result).toEqual({
        data: [
          {
            id: "pkg-1",
            title: "A",
            label: "General",
            status: "draft",
            createdAt: expect.any(Date),
            documentCount: 2,
            signedCount: 1,
            previewDoc: "Doc 1",
          },
        ],
        meta: {
          total: 1,
          page: 1,
          limit: 5,
          totalPages: 1,
        },
      });
    });
  });

  // ==========================================================================
  // SIGN PACKAGE
  // ==========================================================================
  describe("signPackage", () => {
    const packageId = "pkg-1";
    const userId = "user-1";
    const userIpAddress = "127.0.0.1";

    const basePackage = () => ({
      id: packageId,
      userId,
      status: "draft",
      documents: [
        {
          id: "pdoc-1",
          packageId,
          docVersion: {
            id: "v-1",
            document: { id: "doc-1", title: "Doc 1" },
          },
        },
      ],
    });

    const signaturesPayload = [
      {
        packageDocId: "pdoc-1",
        signatureImageUrl: "sig.png",
        pageNumber: 1,
        positionX: 10,
        positionY: 20,
        width: 100,
        height: 50,
        displayQrCode: true,
      },
    ];

    beforeEach(() => {
      mockPackageRepository.findPackageById.mockResolvedValue(basePackage());
      mockUserService.findById.mockResolvedValue({
        id: userId,
        name: "Alice",
        email: "alice@example.com",
      });
      mockVersionRepository.countByDocumentId.mockResolvedValue(1);
      mockPackageRepository.createPackageSignatures.mockResolvedValue([
        { id: "psig-1" },
      ]);
      mockPackageRepository.deleteSignaturesByIds.mockResolvedValue({ count: 1 });
      mockPackageRepository.finalizePackageItemDb.mockResolvedValue({
        newVersionId: "v-2",
      });
      mockPdfService.generateSignedPdf.mockResolvedValue({
        signedFileBuffer: Buffer.from("signed"),
        publicUrl: "signed/v-1.pdf",
        accessCode: "ABCD",
        auditTrailBuffer: Buffer.from("audit"),
      });
      mockFileStorage.uploadFile.mockResolvedValue("audit/v-1.pdf");
      mockVersionRepository.create.mockResolvedValue({ id: "v-2" });
    });

    it("Harus return alreadySigned (tanpa throw) bila paket sudah completed (idempotent guard)", async () => {
      mockPackageRepository.findPackageById.mockResolvedValue({
        ...basePackage(),
        status: "completed",
      });

      const result = await service.signPackage(
        packageId,
        userId,
        signaturesPayload,
        userIpAddress
      );

      expect(result.alreadySigned).toBe(true);
      expect(result.status).toBe("completed");
      expect(mockPdfService.generateSignedPdf).not.toHaveBeenCalled();
    });

    it("Harus throw NotFound jika user tidak ditemukan", async () => {
      mockUserService.findById.mockResolvedValue(null);

      await expect(
        service.signPackage(packageId, userId, signaturesPayload, userIpAddress)
      ).rejects.toThrow(/User tidak ditemukan/);
    });

    it("Harus return completed status jika semua dokumen sukses ditandatangani", async () => {
      const result = await service.signPackage(
        packageId,
        userId,
        signaturesPayload,
        userIpAddress
      );

      expect(result.status).toBe("completed");
      expect(result.success).toEqual(["doc-1"]);
      expect(result.failed).toEqual([]);
      expect(mockPackageRepository.updatePackageStatus).toHaveBeenCalledWith(
        packageId,
        "completed"
      );
    });

    it("Harus simpan accessCode jika ada", async () => {
      await service.signPackage(packageId, userId, signaturesPayload, userIpAddress);

      expect(mockPackageRepository.updateSignature).toHaveBeenCalledWith("psig-1", {
        accessCode: "ABCD",
      });
    });

    it("Harus TIDAK simpan accessCode jika pdfService tidak mengembalikannya", async () => {
      mockPdfService.generateSignedPdf.mockResolvedValue({
        signedFileBuffer: Buffer.from("signed"),
        publicUrl: "signed/v-1.pdf",
        accessCode: null,
      });

      await service.signPackage(packageId, userId, signaturesPayload, userIpAddress);

      expect(mockPackageRepository.updateSignature).not.toHaveBeenCalled();
    });

    it("Harus return partial_failure jika ada dokumen yang gagal", async () => {
      mockPdfService.generateSignedPdf.mockRejectedValue(new Error("PDF oops"));

      const result = await service.signPackage(
        packageId,
        userId,
        signaturesPayload,
        userIpAddress
      );

      expect(result.status).toBe("partial_failure");
      expect(result.failed).toHaveLength(1);
      expect(mockPackageRepository.updatePackageStatus).toHaveBeenCalledWith(
        packageId,
        "partial_failure"
      );
    });

    it("Harus reject dokumen yang sudah capai MAX_VERSION_LIMIT", async () => {
      mockVersionRepository.countByDocumentId.mockResolvedValue(
        DOCUMENT_LIMITS.MAX_VERSION_LIMIT
      );

      const result = await service.signPackage(
        packageId,
        userId,
        signaturesPayload,
        userIpAddress
      );

      expect(result.status).toBe("partial_failure");
      expect(result.failed[0].error).toMatch(/Batas revisi/);
    });

    it("Harus log audit jika auditService tersedia", async () => {
      const req = { ip: userIpAddress };

      await service.signPackage(packageId, userId, signaturesPayload, userIpAddress, req);

      expect(mockAuditService.log).toHaveBeenCalledWith(
        "SIGN_PACKAGE",
        userId,
        packageId,
        expect.any(String),
        req
      );
    });

    it("Harus handle konfigurasi signature yang tidak ditemukan untuk suatu dokumen", async () => {
      const result = await service.signPackage(
        packageId,
        userId,
        [{ packageDocId: "other-pdoc" }],
        userIpAddress
      );

      expect(result.status).toBe("partial_failure");
      expect(result.failed).toHaveLength(1);
    });
  });

  // ==========================================================================
  // UPDATE PACKAGE
  // ==========================================================================
  describe("updatePackage", () => {
    it("Harus delegasikan ke repository setelah verifikasi kepemilikan", async () => {
      mockPackageRepository.findPackageById.mockResolvedValue({
        id: "pkg-1",
        userId: "user-1",
      });
      mockPackageRepository.updatePackage.mockResolvedValue({
        id: "pkg-1",
        title: "Renamed",
      });

      const result = await service.updatePackage("pkg-1", "user-1", {
        title: "Renamed",
      });

      expect(mockPackageRepository.updatePackage).toHaveBeenCalledWith("pkg-1", {
        title: "Renamed",
      });
      expect(result).toEqual({ id: "pkg-1", title: "Renamed" });
    });
  });

  // ==========================================================================
  // DELETE PACKAGE (Soft Delete)
  // ==========================================================================
  describe("deletePackage", () => {
    const userId = "owner-1";
    const packageId = "pkg-1";

    const basePackage = () => ({
      id: packageId,
      userId,
      documents: [
        {
          id: "pdoc-1",
          docVersion: { document: { id: "doc-1" } },
        },
      ],
    });

    it("Harus throw Forbidden jika user bukan owner paket", async () => {
      mockPackageRepository.findPackageById.mockResolvedValue({
        ...basePackage(),
        userId: "different-owner",
      });

      await expect(service.deletePackage(packageId, userId)).rejects.toThrow(
        /Hanya pemilik paket/
      );
    });

    it("Harus soft-delete dokumen turunan dan paket (tanpa hapus file)", async () => {
      mockPackageRepository.findPackageById.mockResolvedValue(basePackage());

      const result = await service.deletePackage(packageId, userId);

      // File TIDAK boleh dihapus saat soft delete — biar bisa di-restore.
      expect(mockFileStorage.deleteFile).not.toHaveBeenCalled();
      expect(mockVersionRepository.findStorageUrlsByDocumentId).not.toHaveBeenCalled();

      // Dokumen turunan di-soft-delete (extension intercept).
      expect(mockDocumentRepository.deleteById).toHaveBeenCalledWith("doc-1");
      // Paket di-soft-delete.
      expect(mockPackageRepository.deletePackage).toHaveBeenCalledWith(packageId);
      expect(result).toBe(true);
    });

    it("Harus tetap soft-delete paket meski soft-delete dokumen turunan gagal (best-effort)", async () => {
      mockPackageRepository.findPackageById.mockResolvedValue(basePackage());
      mockDocumentRepository.deleteById.mockRejectedValueOnce(new Error("DB down"));

      await service.deletePackage(packageId, userId);

      // Paket tetap di-soft-delete walau cleanup dokumen gagal.
      expect(mockPackageRepository.deletePackage).toHaveBeenCalledWith(packageId);
    });

    it("Harus log audit jika auditService tersedia", async () => {
      mockPackageRepository.findPackageById.mockResolvedValue(basePackage());

      await service.deletePackage(packageId, userId);

      expect(mockAuditService.log).toHaveBeenCalledWith(
        "DELETE_PACKAGE",
        userId,
        packageId,
        expect.any(String)
      );
    });
  });
});
