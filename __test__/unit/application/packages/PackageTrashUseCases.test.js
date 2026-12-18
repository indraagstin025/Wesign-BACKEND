import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { PackageTrashUseCases } from "../../../../src/application/packages/PackageTrashUseCases.js";

describe("PackageTrashUseCases Unit Tests", () => {
  let packageRepository;
  let documentRepository;
  let auditService;
  let invalidatePkgsListCache;
  let invalidateDocsListCacheForUser;
  let getPackageDetails;
  let cleanupUploadedPackageFiles;
  let useCases;

  const mockUserId = "user-123";
  const mockOtherUserId = "user-stranger-999";
  const mockPackageId = "pkg-456";

  beforeEach(() => {
    jest.clearAllMocks();

    packageRepository = {
      deletePackage: jest.fn(),
      findDeletedPackages: jest.fn(),
      findDeletedPackageById: jest.fn(),
      restorePackage: jest.fn(),
      hardDeletePackage: jest.fn(),
    };

    documentRepository = {
      deleteById: jest.fn(),
      hardDelete: jest.fn(),
    };

    auditService = {
      log: jest.fn(),
    };

    invalidatePkgsListCache = jest.fn();
    invalidateDocsListCacheForUser = jest.fn();
    getPackageDetails = jest.fn();
    cleanupUploadedPackageFiles = jest.fn().mockResolvedValue();

    useCases = new PackageTrashUseCases({
      packageRepository,
      documentRepository,
      auditService,
      invalidatePkgsListCache,
      invalidateDocsListCacheForUser,
      getPackageDetails,
      cleanupUploadedPackageFiles,
    });
  });

  describe("Constructor", () => {
    it("melempar InternalServerError jika packageRepository atau documentRepository tidak diberikan", () => {
      expect(() => new PackageTrashUseCases({})).toThrow(
        "PackageTrashUseCases: packageRepository dan documentRepository wajib diberikan."
      );

      expect(() => new PackageTrashUseCases({ packageRepository })).toThrow(
        "PackageTrashUseCases: packageRepository dan documentRepository wajib diberikan."
      );
    });
  });

  describe("deletePackage", () => {
    it("Happy Path: berhasil melakukan soft delete pada paket dan dokumen di dalamnya", async () => {
      // Arrange
      const mockPkg = {
        id: mockPackageId,
        userId: mockUserId,
        documents: [
          { docVersion: { document: { id: "doc-1" } } },
          { docVersion: { document: { id: "doc-2" } } },
        ],
      };
      getPackageDetails.mockResolvedValue(mockPkg);
      documentRepository.deleteById.mockResolvedValue(true);
      packageRepository.deletePackage.mockResolvedValue(true);

      // Act
      const result = await useCases.deletePackage(mockPackageId, mockUserId);

      // Assert
      expect(getPackageDetails).toHaveBeenCalledWith(mockPackageId, mockUserId);
      expect(documentRepository.deleteById).toHaveBeenCalledWith("doc-1");
      expect(documentRepository.deleteById).toHaveBeenCalledWith("doc-2");
      expect(packageRepository.deletePackage).toHaveBeenCalledWith(mockPackageId);
      expect(auditService.log).toHaveBeenCalledWith(
        "DELETE_PACKAGE",
        mockUserId,
        mockPackageId,
        "Menghapus paket (soft delete)."
      );
      expect(invalidatePkgsListCache).toHaveBeenCalledWith(mockUserId);
      expect(invalidateDocsListCacheForUser).toHaveBeenCalledWith(mockUserId);
      expect(result).toBe(true);
    });

    it("Security / BOLA: melempar Forbidden jika bukan pemilik paket yang menghapus", async () => {
      // Arrange
      const mockPkg = {
        id: mockPackageId,
        userId: mockOtherUserId,
        documents: [],
      };
      getPackageDetails.mockResolvedValue(mockPkg);

      // Act & Assert
      await expect(useCases.deletePackage(mockPackageId, mockUserId)).rejects.toThrow(
        "Hanya pemilik paket yang dapat menghapus paket ini."
      );

      expect(packageRepository.deletePackage).not.toHaveBeenCalled();
      expect(invalidatePkgsListCache).not.toHaveBeenCalled();
    });

    it("Error Tolerance: tetap melanjutkan soft delete paket meski salah satu dokumen child gagal di-delete", async () => {
      // Arrange
      const mockPkg = {
        id: mockPackageId,
        userId: mockUserId,
        documents: [
          { docVersion: { document: { id: "doc-fail" } } },
          { docVersion: { document: { id: "doc-ok" } } },
        ],
      };
      getPackageDetails.mockResolvedValue(mockPkg);
      documentRepository.deleteById
        .mockRejectedValueOnce(new Error("DB Constraint Error"))
        .mockResolvedValueOnce(true);
      packageRepository.deletePackage.mockResolvedValue(true);

      // Act
      const result = await useCases.deletePackage(mockPackageId, mockUserId);

      // Assert
      expect(documentRepository.deleteById).toHaveBeenCalledWith("doc-fail");
      expect(documentRepository.deleteById).toHaveBeenCalledWith("doc-ok");
      expect(packageRepository.deletePackage).toHaveBeenCalledWith(mockPackageId);
      expect(result).toBe(true);
    });

    it("Boundary Case: menangani paket yang tidak memiliki dokumen (pkg.documents null/undefined)", async () => {
      // Arrange
      const mockPkg = {
        id: mockPackageId,
        userId: mockUserId,
        documents: null,
      };
      getPackageDetails.mockResolvedValue(mockPkg);
      packageRepository.deletePackage.mockResolvedValue(true);

      // Act
      const result = await useCases.deletePackage(mockPackageId, mockUserId);

      // Assert
      expect(documentRepository.deleteById).not.toHaveBeenCalled();
      expect(packageRepository.deletePackage).toHaveBeenCalledWith(mockPackageId);
      expect(result).toBe(true);
    });

    it("Security (K-02): tidak menghapus dokumen milik user lain atau dokumen non-PackageItem saat deletePackage", async () => {
      const mockPkg = {
        id: mockPackageId,
        userId: mockUserId,
        documents: [
          { docVersion: { document: { id: "doc-other-user", userId: mockOtherUserId, type: "PackageItem" } } },
          { docVersion: { document: { id: "doc-standalone", userId: mockUserId, type: "General" } } },
          { docVersion: { document: { id: "doc-group", userId: mockUserId, groupId: 5, type: "PackageItem" } } },
          { docVersion: { document: { id: "doc-own-pkg", userId: mockUserId, type: "PackageItem", groupId: null } } },
        ],
      };
      getPackageDetails.mockResolvedValue(mockPkg);
      documentRepository.deleteById.mockResolvedValue(true);
      packageRepository.deletePackage.mockResolvedValue(true);

      await useCases.deletePackage(mockPackageId, mockUserId);

      expect(documentRepository.deleteById).toHaveBeenCalledTimes(1);
      expect(documentRepository.deleteById).toHaveBeenCalledWith("doc-own-pkg");
    });

    it("Conflict: menolak deletePackage jika ada dokumen child yang berstatus finalizing", async () => {
      const mockPkg = {
        id: mockPackageId,
        userId: mockUserId,
        documents: [
          { docVersion: { document: { id: "doc-fin", userId: mockUserId, type: "PackageItem", status: "finalizing" } } },
        ],
      };
      getPackageDetails.mockResolvedValue(mockPkg);

      await expect(useCases.deletePackage(mockPackageId, mockUserId)).rejects.toThrow(/finalizing/i);
      expect(packageRepository.deletePackage).not.toHaveBeenCalled();
      expect(documentRepository.deleteById).not.toHaveBeenCalled();
    });
  });

  describe("getMyDeletedPackages", () => {
    it("Happy Path: berhasil mengambil daftar paket yang dihapus untuk user", async () => {
      // Arrange
      const mockDeleted = { data: [{ id: mockPackageId }], meta: { total: 1 } };
      packageRepository.findDeletedPackages.mockResolvedValue(mockDeleted);

      // Act
      const result = await useCases.getMyDeletedPackages(mockUserId, { page: 1, limit: 10 });

      // Assert
      expect(packageRepository.findDeletedPackages).toHaveBeenCalledWith({
        page: 1,
        limit: 10,
        userId: mockUserId,
      });
      expect(result).toEqual(mockDeleted);
    });
  });

  describe("restoreMyPackage", () => {
    it("Happy Path: berhasil me-restore paket milik sendiri dari trash", async () => {
      // Arrange
      const mockDeletedPkg = { id: mockPackageId, userId: mockUserId };
      const restoredPkg = { ...mockDeletedPkg, deletedAt: null };
      packageRepository.findDeletedPackageById.mockResolvedValue(mockDeletedPkg);
      packageRepository.restorePackage.mockResolvedValue(restoredPkg);

      // Act
      const result = await useCases.restoreMyPackage(mockPackageId, mockUserId);

      // Assert
      expect(packageRepository.findDeletedPackageById).toHaveBeenCalledWith(mockPackageId, mockUserId);
      expect(packageRepository.restorePackage).toHaveBeenCalledWith(mockPackageId);
      expect(invalidatePkgsListCache).toHaveBeenCalledWith(mockUserId);
      expect(invalidateDocsListCacheForUser).toHaveBeenCalledWith(mockUserId);
      expect(result).toEqual(restoredPkg);
    });

    it("Negative Path: melempar NotFound jika paket tidak ada di trash", async () => {
      // Arrange
      packageRepository.findDeletedPackageById.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.restoreMyPackage(mockPackageId, mockUserId)).rejects.toThrow(
        "Paket tidak ditemukan di trash."
      );

      expect(packageRepository.restorePackage).not.toHaveBeenCalled();
    });

    it("Security / BOLA: melempar NotFound jika paket di trash bukan milik user (repository filter by userId)", async () => {
      // Arrange: findDeletedPackageById melakukan scoping userId dan mengembalikan null
      packageRepository.findDeletedPackageById.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.restoreMyPackage(mockPackageId, mockUserId)).rejects.toThrow(
        "Paket tidak ditemukan di trash."
      );

      expect(packageRepository.findDeletedPackageById).toHaveBeenCalledWith(mockPackageId, mockUserId);
      expect(packageRepository.restorePackage).not.toHaveBeenCalled();
    });
  });

  describe("hardDeletePackage", () => {
    it("Happy Path: berhasil menghapus permanen paket, file fisik di S3, dan dokumen child", async () => {
      // Arrange
      const mockDeletedPkg = {
        id: mockPackageId,
        userId: mockUserId,
        documents: [
          {
            docVersion: {
              url: "s3://bucket/doc-1.pdf",
              auditTrailUrl: "s3://bucket/audit-1.pdf",
              documentId: "doc-id-1",
            },
          },
          {
            docVersion: {
              url: "s3://bucket/doc-2.pdf",
              auditTrailUrl: null,
              documentId: "doc-id-2",
            },
          },
        ],
      };
      packageRepository.findDeletedPackageById.mockResolvedValue(mockDeletedPkg);
      packageRepository.hardDeletePackage.mockResolvedValue(true);
      documentRepository.hardDelete.mockResolvedValue(true);

      // Act
      const result = await useCases.hardDeletePackage(mockPackageId, mockUserId);

      // Assert
      expect(cleanupUploadedPackageFiles).toHaveBeenCalledWith([
        "s3://bucket/doc-1.pdf",
        "s3://bucket/audit-1.pdf",
        "s3://bucket/doc-2.pdf",
      ]);
      expect(documentRepository.hardDelete).toHaveBeenCalledWith("doc-id-1");
      expect(documentRepository.hardDelete).toHaveBeenCalledWith("doc-id-2");
      expect(packageRepository.hardDeletePackage).toHaveBeenCalledWith(mockPackageId);
      expect(auditService.log).toHaveBeenCalledWith(
        "HARD_DELETE_PACKAGE",
        mockUserId,
        mockPackageId,
        "Menghapus paket secara permanen."
      );
      expect(invalidatePkgsListCache).toHaveBeenCalledWith(mockUserId);
      expect(invalidateDocsListCacheForUser).toHaveBeenCalledWith(mockUserId);
      expect(result).toBe(true);
    });

    it("Negative Path: melempar NotFound jika paket tidak ada di trash", async () => {
      // Arrange
      packageRepository.findDeletedPackageById.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.hardDeletePackage(mockPackageId, mockUserId)).rejects.toThrow(
        "Paket tidak ditemukan di trash."
      );

      expect(packageRepository.hardDeletePackage).not.toHaveBeenCalled();
    });

    it("Security / BOLA: melempar NotFound jika mencoba hard delete paket bukan milik user (repository filter by userId)", async () => {
      // Arrange: findDeletedPackageById melakukan scoping userId dan mengembalikan null
      packageRepository.findDeletedPackageById.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.hardDeletePackage(mockPackageId, mockUserId)).rejects.toThrow(
        "Paket tidak ditemukan di trash."
      );

      expect(packageRepository.findDeletedPackageById).toHaveBeenCalledWith(mockPackageId, mockUserId);
      expect(packageRepository.hardDeletePackage).not.toHaveBeenCalled();
    });
  });
});
