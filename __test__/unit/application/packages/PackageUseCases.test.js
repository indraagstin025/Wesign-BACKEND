import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { PackageUseCases } from "../../../../src/application/packages/PackageUseCases.js";
import { DOCUMENT_LIMITS } from "../../../../src/config/constants.js";

// Mock PackageCache functions
jest.mock("../../../../src/application/packages/PackageCache.js", () => ({
  invalidatePkgsListCache: jest.fn().mockResolvedValue(),
  invalidateDocsListCacheForUser: jest.fn().mockResolvedValue(),
}));

describe("PackageUseCases Unit Tests", () => {
  let packageRepository;
  let documentRepository;
  let versionRepository;
  let pdfService;
  let auditService;
  let userService;
  let fileStorage;
  let accessGuard;
  let useCases;

  const mockUserId = "user-123";
  const mockPackageId = "pkg-456";

  beforeEach(() => {
    jest.clearAllMocks();

    packageRepository = {
      createPackageWithDocuments: jest.fn(),
      updatePackage: jest.fn(),
      findPackageById: jest.fn(),
    };

    documentRepository = {
      findById: jest.fn(),
    };

    versionRepository = {};
    pdfService = {};
    auditService = {};
    userService = {};
    fileStorage = {};
    accessGuard = {
      verifyAccess: jest.fn().mockResolvedValue(),
    };

    useCases = new PackageUseCases({
      packageRepository,
      documentRepository,
      versionRepository,
      pdfService,
      auditService,
      userService,
      fileStorage,
      accessGuard,
    });
  });

  describe("Constructor", () => {
    it("melempar InternalServerError jika dependency repository tidak lengkap", () => {
      expect(() => new PackageUseCases({})).toThrow(
        "PackageService: Semua Repository dan Service pendukung wajib diberikan."
      );
    });
  });

  describe("createPackage", () => {
    it("Happy Path: berhasil membuat paket dari kumpulan dokumen yang valid", async () => {
      // Arrange
      const documentIds = ["doc-1", "doc-2"];
      documentRepository.findById
        .mockResolvedValueOnce({
          id: "doc-1",
          title: "Kontrak A",
          currentVersionId: "v-1",
          status: "draft",
        })
        .mockResolvedValueOnce({
          id: "doc-2",
          title: "Kontrak B",
          currentVersionId: "v-2",
          status: "pending",
        });

      const mockPkg = { id: mockPackageId, title: "Paket Kontrak Baru", label: "Legal" };
      packageRepository.createPackageWithDocuments.mockResolvedValue(mockPkg);

      // Act
      const result = await useCases.createPackage(mockUserId, "Paket Kontrak Baru", documentIds, "Legal");

      // Assert
      expect(documentRepository.findById).toHaveBeenCalledWith("doc-1", mockUserId);
      expect(documentRepository.findById).toHaveBeenCalledWith("doc-2", mockUserId);
      expect(accessGuard.verifyAccess).toHaveBeenCalledTimes(2);
      expect(packageRepository.createPackageWithDocuments).toHaveBeenCalledWith(
        mockUserId,
        "Paket Kontrak Baru",
        "Legal",
        ["v-1", "v-2"]
      );
      expect(result).toEqual(mockPkg);
    });

    it("Negative Path: melempar BadRequest jika documentIds kosong atau bukan array", async () => {
      await expect(
        useCases.createPackage(mockUserId, "Title", [])
      ).rejects.toThrow("Daftar dokumen tidak boleh kosong.");

      await expect(
        useCases.createPackage(mockUserId, "Title", null)
      ).rejects.toThrow("Daftar dokumen tidak boleh kosong.");
    });

    it("Negative Path: melempar BadRequest jika documentIds melebihi batas maksimal", async () => {
      const tooMany = Array.from({ length: DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS + 1 }, (_, i) => `doc-${i}`);

      await expect(
        useCases.createPackage(mockUserId, "Title", tooMany)
      ).rejects.toThrow(`Maksimal ${DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS} dokumen per paket.`);
    });

    it("Negative Path: melempar NotFound jika salah satu dokumen tidak ditemukan", async () => {
      documentRepository.findById.mockResolvedValue(null);

      await expect(
        useCases.createPackage(mockUserId, "Title", ["doc-not-found"])
      ).rejects.toThrow("Dokumen dengan ID 'doc-not-found' tidak ditemukan.");
    });

    it("Negative Path: melempar InvalidVersion jika dokumen tidak memiliki currentVersionId", async () => {
      documentRepository.findById.mockResolvedValue({
        id: "doc-no-ver",
        title: "No Version",
        currentVersionId: null,
      });

      await expect(
        useCases.createPackage(mockUserId, "Title", ["doc-no-ver"])
      ).rejects.toThrow("Dokumen tidak memiliki versi aktif.");
    });

    it("Negative Path: melempar BadRequest jika status dokumen sudah completed", async () => {
      documentRepository.findById.mockResolvedValue({
        id: "doc-completed",
        title: "Sudah Ditandatangani",
        currentVersionId: "v-c",
        status: "completed",
      });

      await expect(
        useCases.createPackage(mockUserId, "Title", ["doc-completed"])
      ).rejects.toThrow("Dokumen 'Sudah Ditandatangani' sudah selesai.");
    });

    it("Security (K-01): menolak pembuatan paket dari dokumen milik user lain, dokumen grup, atau ID duplikat", async () => {
      documentRepository.findById.mockResolvedValueOnce({
        id: "doc-other",
        userId: "victim-999",
        title: "Milik Orang Lain",
        currentVersionId: "v-1",
        status: "draft",
      });
      await expect(
        useCases.createPackage(mockUserId, "Title", ["doc-other"])
      ).rejects.toThrow("Hanya pemilik dokumen yang dapat memasukkan 'Milik Orang Lain' ke dalam paket.");

      documentRepository.findById.mockResolvedValueOnce({
        id: "doc-group",
        userId: mockUserId,
        groupId: 10,
        title: "Dokumen Grup",
        currentVersionId: "v-1",
        status: "draft",
      });
      await expect(
        useCases.createPackage(mockUserId, "Title", ["doc-group"])
      ).rejects.toThrow("Dokumen grup 'Dokumen Grup' tidak dapat dimasukkan ke dalam paket personal.");

      await expect(
        useCases.createPackage(mockUserId, "Title", ["doc-1", "doc-1"])
      ).rejects.toThrow("Daftar dokumen paket mengandung ID duplikat atau tidak valid.");
    });
  });

  describe("Delegation & Update Package", () => {
    it("updatePackage: berhasil memvalidasi keberadaan paket dan memperbarui datanya", async () => {
      // Arrange
      const existingPkg = { id: mockPackageId, userId: mockUserId, title: "Old Title" };
      packageRepository.findPackageById.mockResolvedValue(existingPkg);
      const updatedPkg = { ...existingPkg, title: "New Title", label: "Urgent" };
      packageRepository.updatePackage.mockResolvedValue(updatedPkg);

      // Act
      const result = await useCases.updatePackage(mockPackageId, mockUserId, {
        title: "New Title",
        label: "Urgent",
      });

      // Assert
      expect(packageRepository.findPackageById).toHaveBeenCalledWith(mockPackageId, mockUserId);
      expect(packageRepository.updatePackage).toHaveBeenCalledWith(mockPackageId, {
        title: "New Title",
        label: "Urgent",
      });
      expect(result).toEqual(updatedPkg);
    });

    it("Delegations: mendelegasikan panggilan ke use case terkait secara benar", async () => {
      // Test _query delegation
      packageRepository.findPackageById.mockResolvedValue({ id: mockPackageId });
      const details = await useCases.getPackageDetails(mockPackageId, mockUserId);
      expect(details).toEqual({ id: mockPackageId });

      // Test _upload delegation
      useCases._upload.getBatchPresignedUrls = jest.fn().mockResolvedValue({ items: [] });
      const presigned = await useCases.getBatchPresignedUrls(mockUserId, []);
      expect(presigned).toEqual({ items: [] });

      // Test _signing delegation
      useCases._signing.signPackage = jest.fn().mockResolvedValue({ status: "completed" });
      const signRes = await useCases.signPackage(mockPackageId, mockUserId, []);
      expect(signRes).toEqual({ status: "completed" });

      // Test _trash delegation
      useCases._trash.deletePackage = jest.fn().mockResolvedValue(true);
      const delRes = await useCases.deletePackage(mockPackageId, mockUserId);
      expect(delRes).toBe(true);

      useCases._trash.getMyDeletedPackages = jest.fn().mockResolvedValue({ data: [] });
      const delList = await useCases.getMyDeletedPackages(mockUserId);
      expect(delList).toEqual({ data: [] });

      useCases._trash.restoreMyPackage = jest.fn().mockResolvedValue({ id: mockPackageId });
      const resPkg = await useCases.restoreMyPackage(mockPackageId, mockUserId);
      expect(resPkg).toEqual({ id: mockPackageId });

      useCases._trash.hardDeletePackage = jest.fn().mockResolvedValue(true);
      const hardDelRes = await useCases.hardDeletePackage(mockPackageId, mockUserId);
      expect(hardDelRes).toBe(true);
    });
  });
});
