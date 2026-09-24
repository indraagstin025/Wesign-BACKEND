import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { PackageQueryUseCases } from "../../../../src/application/packages/PackageQueryUseCases.js";

// Mock cache module
jest.mock("../../../../src/lib/cache.js", () => ({
  cacheAside: jest.fn((key, fn) => fn()),
}));

describe("PackageQueryUseCases Unit Tests", () => {
  let packageRepository;
  let useCases;

  const mockUserId = "user-123";
  const mockPackageId = "pkg-456";

  beforeEach(() => {
    jest.clearAllMocks();

    packageRepository = {
      findAllPackages: jest.fn(),
      findPackageById: jest.fn(),
    };

    useCases = new PackageQueryUseCases({ packageRepository });
  });

  describe("Constructor", () => {
    it("melempar InternalServerError jika packageRepository tidak diberikan", () => {
      // Act & Assert
      expect(() => new PackageQueryUseCases({})).toThrow(
        "PackageQueryUseCases: packageRepository wajib diberikan."
      );
    });
  });

  describe("getAllPackages", () => {
    it("Happy Path: berhasil mengambil daftar paket dan memetakan struktur data dengan benar", async () => {
      // Arrange
      const rawPackages = [
        {
          id: "pkg-1",
          title: "Paket Kontrak Kerjasama",
          label: "Urgent",
          status: "pending",
          createdAt: new Date("2026-01-01"),
          documentCount: 3,
          signedCount: 1,
          previewDoc: { id: "doc-1", title: "Kontrak Utama.pdf" },
          extraInternalField: "should_be_stripped",
        },
        {
          id: "pkg-2",
          title: "Paket Onboarding",
          label: "HR",
          status: "completed",
          createdAt: new Date("2026-01-02"),
          documentCount: 2,
          signedCount: 2,
          previewDoc: null,
        },
      ];

      const meta = { total: 2, page: 1, limit: 5, totalPages: 1 };
      packageRepository.findAllPackages.mockResolvedValue({ data: rawPackages, meta });

      // Act
      const result = await useCases.getAllPackages(mockUserId, { page: 1, limit: 5 });

      // Assert
      expect(packageRepository.findAllPackages).toHaveBeenCalledWith(mockUserId, {
        page: 1,
        limit: 5,
        status: null,
        search: null,
      });

      expect(result.data).toHaveLength(2);
      expect(result.data[0]).toEqual({
        id: "pkg-1",
        title: "Paket Kontrak Kerjasama",
        label: "Urgent",
        status: "pending",
        createdAt: expect.any(Date),
        documentCount: 3,
        signedCount: 1,
        previewDoc: { id: "doc-1", title: "Kontrak Utama.pdf" },
      });
      expect(result.data[0]).not.toHaveProperty("extraInternalField");
      expect(result.meta).toEqual(meta);
    });

    it("Happy Path: meneruskan parameter filter status dan pencarian ke repository", async () => {
      // Arrange
      packageRepository.findAllPackages.mockResolvedValue({ data: [], meta: { total: 0 } });

      // Act
      await useCases.getAllPackages(mockUserId, {
        page: 2,
        limit: 10,
        status: "pending",
        search: "Perjanjian",
      });

      // Assert
      expect(packageRepository.findAllPackages).toHaveBeenCalledWith(mockUserId, {
        page: 2,
        limit: 10,
        status: "pending",
        search: "Perjanjian",
      });
    });

    it("Boundary Case: mengembalikan data kosong saat user tidak memiliki paket", async () => {
      // Arrange
      packageRepository.findAllPackages.mockResolvedValue({
        data: [],
        meta: { total: 0, page: 1, limit: 5, totalPages: 0 },
      });

      // Act
      const result = await useCases.getAllPackages(mockUserId);

      // Assert
      expect(result.data).toEqual([]);
      expect(result.meta.total).toBe(0);
    });
  });

  describe("getPackageDetails", () => {
    it("Happy Path: berhasil mengembalikan detail paket jika paket ditemukan", async () => {
      // Arrange
      const mockPkg = {
        id: mockPackageId,
        userId: mockUserId,
        title: "Paket Finansial",
        documents: [
          { id: "pdoc-1", docVersion: { document: { id: "doc-1", title: "Doc 1" } } },
        ],
      };
      packageRepository.findPackageById.mockResolvedValue(mockPkg);

      // Act
      const result = await useCases.getPackageDetails(mockPackageId, mockUserId);

      // Assert
      expect(packageRepository.findPackageById).toHaveBeenCalledWith(mockPackageId, mockUserId);
      expect(result).toEqual(mockPkg);
    });

    it("Negative Path: melempar NotFound jika paket tidak ditemukan", async () => {
      // Arrange
      packageRepository.findPackageById.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.getPackageDetails(mockPackageId, mockUserId)
      ).rejects.toThrow("Paket tidak ditemukan.");

      expect(packageRepository.findPackageById).toHaveBeenCalledWith(mockPackageId, mockUserId);
    });
  });
});
