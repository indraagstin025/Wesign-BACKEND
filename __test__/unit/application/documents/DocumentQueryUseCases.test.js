import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { DocumentQueryUseCases } from "../../../../src/application/documents/DocumentQueryUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import DocumentError from "../../../../src/errors/DocumentError.js";

describe("DocumentQueryUseCases", () => {
  let useCases;
  let mockContext;
  const mockUserId = "user-123";
  const mockDocId = "doc-456";

  beforeEach(() => {
    mockContext = {
      documentRepository: {
        findAllByUserId: jest.fn(),
      },
      versionRepository: {
        findHistoryByDocumentId: jest.fn(),
      },
      getDocumentById: jest.fn(),
    };

    useCases = new DocumentQueryUseCases(mockContext);
  });

  describe("getAllDocuments", () => {
    it("Happy Path: berhasil mengambil daftar dokumen dengan paginasi dan filter", async () => {
      // Arrange
      const mockResult = {
        data: [{ id: "doc-1", title: "Kontrak" }],
        meta: { total: 1, page: 1, limit: 10, totalPages: 1 },
      };
      mockContext.documentRepository.findAllByUserId.mockResolvedValue(mockResult);

      // Act
      const result = await useCases.getAllDocuments(mockUserId, "Kontrak", 1, 10, "COMPLETED");

      // Assert
      expect(mockContext.documentRepository.findAllByUserId).toHaveBeenCalledWith(
        mockUserId,
        "Kontrak",
        1,
        10,
        "COMPLETED"
      );
      expect(result).toEqual(mockResult);
    });

    it("Happy Path: menggunakan nilai default untuk search, page, limit, status", async () => {
      // Arrange
      const mockResult = { data: [], meta: { total: 0, page: 1, limit: 10, totalPages: 0 } };
      mockContext.documentRepository.findAllByUserId.mockResolvedValue(mockResult);

      // Act
      const result = await useCases.getAllDocuments(mockUserId);

      // Assert
      expect(mockContext.documentRepository.findAllByUserId).toHaveBeenCalledWith(
        mockUserId,
        "",
        1,
        10,
        ""
      );
      expect(result).toEqual(mockResult);
    });

    it("Negative Path: melempar BadRequest jika userId tidak diberikan", async () => {
      // Arrange & Act & Assert
      await expect(useCases.getAllDocuments(null)).rejects.toThrow("ID user tidak ditemukan.");
      await expect(useCases.getAllDocuments("")).rejects.toThrow("ID user tidak ditemukan.");
      expect(mockContext.documentRepository.findAllByUserId).not.toHaveBeenCalled();
    });

    it("Boundary Case: menangani hasil data kosong dari repository", async () => {
      // Arrange
      mockContext.documentRepository.findAllByUserId.mockResolvedValue({
        data: [],
        meta: { total: 0, page: 999, limit: 50, totalPages: 0 },
      });

      // Act
      const result = await useCases.getAllDocuments(mockUserId, "non-existent", 999, 50);

      // Assert
      expect(result.data).toEqual([]);
      expect(result.meta.total).toBe(0);
    });
  });

  describe("getDocumentHistory", () => {
    it("Happy Path: berhasil mengurutkan riwayat versi secara kronologis dan menyematkan versionNumber berurutan", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, title: "Laporan" };
      mockContext.getDocumentById.mockResolvedValue(mockDoc);

      const rawHistory = [
        { id: "v3", createdAt: new Date("2026-03-01T10:00:00Z"), hash: "h3" },
        { id: "v1", createdAt: new Date("2026-01-01T10:00:00Z"), hash: "h1" },
        { id: "v2", createdAt: new Date("2026-02-01T10:00:00Z"), hash: "h2" },
      ];
      mockContext.versionRepository.findHistoryByDocumentId.mockResolvedValue(rawHistory);

      // Act
      const result = await useCases.getDocumentHistory(mockDocId, mockUserId);

      // Assert
      expect(mockContext.getDocumentById).toHaveBeenCalledWith(mockDocId, mockUserId);
      expect(mockContext.versionRepository.findHistoryByDocumentId).toHaveBeenCalledWith(mockDocId);

      expect(result).toHaveLength(3);
      // v1 is earliest (versionNumber 1)
      // v2 is middle (versionNumber 2)
      // v3 is latest (versionNumber 3)
      const v1Result = result.find((v) => v.id === "v1");
      const v2Result = result.find((v) => v.id === "v2");
      const v3Result = result.find((v) => v.id === "v3");

      expect(v1Result.versionNumber).toBe(1);
      expect(v2Result.versionNumber).toBe(2);
      expect(v3Result.versionNumber).toBe(3);
    });

    it("Negative Path: melempar error jika dokumen tidak ditemukan", async () => {
      // Arrange
      mockContext.getDocumentById.mockRejectedValue(DocumentError.NotFound(mockDocId));

      // Act & Assert
      await expect(useCases.getDocumentHistory(mockDocId, mockUserId)).rejects.toThrow(
        DocumentError
      );
      expect(mockContext.versionRepository.findHistoryByDocumentId).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar error jika user tidak memiliki akses terhadap dokumen", async () => {
      // Arrange
      mockContext.getDocumentById.mockRejectedValue(
        DocumentError.Forbidden("User tidak memiliki akses.")
      );

      // Act & Assert
      await expect(useCases.getDocumentHistory(mockDocId, mockUserId)).rejects.toThrow(
        "User tidak memiliki akses."
      );
      expect(mockContext.versionRepository.findHistoryByDocumentId).not.toHaveBeenCalled();
    });

    it("Boundary Case: riwayat versi kosong menghasilkan array kosong", async () => {
      // Arrange
      mockContext.getDocumentById.mockResolvedValue({ id: mockDocId });
      mockContext.versionRepository.findHistoryByDocumentId.mockResolvedValue([]);

      // Act
      const result = await useCases.getDocumentHistory(mockDocId, mockUserId);

      // Assert
      expect(result).toEqual([]);
    });

    it("Boundary Case: satu versi tunggal memiliki versionNumber = 1", async () => {
      // Arrange
      mockContext.getDocumentById.mockResolvedValue({ id: mockDocId });
      mockContext.versionRepository.findHistoryByDocumentId.mockResolvedValue([
        { id: "v-single", createdAt: new Date("2026-01-01T10:00:00Z") },
      ]);

      // Act
      const result = await useCases.getDocumentHistory(mockDocId, mockUserId);

      // Assert
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("v-single");
      expect(result[0].versionNumber).toBe(1);
    });
  });
});
