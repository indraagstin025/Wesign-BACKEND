import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { DocumentMetadataUseCases } from "../../../../src/application/documents/DocumentMetadataUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import DocumentError from "../../../../src/errors/DocumentError.js";
import { USER_ALLOWED_DOCUMENT_TYPES } from "../../../../src/config/constants.js";

describe("DocumentMetadataUseCases", () => {
  let useCases;
  let mockContext;
  const mockUserId = "user-123";
  const mockDocId = "doc-456";

  beforeEach(() => {
    mockContext = {
      getDocumentById: jest.fn(),
      _verifyOwnership: jest.fn(),
      _invalidateDocsListCache: jest.fn().mockResolvedValue(),
      documentRepository: {
        findPersonalByTitle: jest.fn(),
        updateMetadata: jest.fn(),
      },
    };

    useCases = new DocumentMetadataUseCases(mockContext);
  });

  describe("updateDocument", () => {
    it("Happy Path: berhasil memperbarui title dokumen yang valid dan meng-invalidate cache", async () => {
      // Arrange
      const existingDoc = { id: mockDocId, userId: mockUserId, title: "Old Title", type: "General" };
      const updatedDoc = { ...existingDoc, title: "New Valid Title" };

      mockContext.getDocumentById.mockResolvedValue(existingDoc);
      mockContext.documentRepository.findPersonalByTitle.mockResolvedValue(null);
      mockContext.documentRepository.updateMetadata.mockResolvedValue(updatedDoc);

      // Act
      const result = await useCases.updateDocument(mockDocId, mockUserId, { title: "New Valid Title" });

      // Assert
      expect(mockContext.getDocumentById).toHaveBeenCalledWith(mockDocId, mockUserId);
      expect(mockContext._verifyOwnership).toHaveBeenCalledWith(
        existingDoc,
        mockUserId,
        "Hanya pemilik dokumen yang dapat melakukan aksi ini."
      );
      expect(mockContext.documentRepository.findPersonalByTitle).toHaveBeenCalledWith(
        mockUserId,
        "New Valid Title",
        { excludeDocumentId: mockDocId }
      );
      expect(mockContext.documentRepository.updateMetadata).toHaveBeenCalledWith(mockDocId, {
        title: "New Valid Title",
      });
      expect(mockContext._invalidateDocsListCache).toHaveBeenCalledWith(mockUserId);
      expect(result).toEqual(updatedDoc);
    });

    it("Happy Path: berhasil memperbarui type dokumen jika tipe valid", async () => {
      // Arrange
      const validType = USER_ALLOWED_DOCUMENT_TYPES[0] || "Surat Perjanjian";
      const existingDoc = { id: mockDocId, userId: mockUserId, title: "Doc Title", type: "General" };
      const updatedDoc = { ...existingDoc, type: validType };

      mockContext.getDocumentById.mockResolvedValue(existingDoc);
      mockContext.documentRepository.updateMetadata.mockResolvedValue(updatedDoc);

      // Act
      const result = await useCases.updateDocument(mockDocId, mockUserId, { type: validType });

      // Assert
      expect(mockContext.documentRepository.findPersonalByTitle).not.toHaveBeenCalled();
      expect(mockContext.documentRepository.updateMetadata).toHaveBeenCalledWith(mockDocId, {
        type: validType,
      });
      expect(result.type).toBe(validType);
      expect(mockContext._invalidateDocsListCache).toHaveBeenCalledWith(mockUserId);
    });

    it("Negative Path: melempar Forbidden jika bukan pemilik dokumen", async () => {
      // Arrange
      const existingDoc = { id: mockDocId, userId: "other-user", title: "Doc Title" };
      mockContext.getDocumentById.mockResolvedValue(existingDoc);
      mockContext._verifyOwnership.mockImplementation(() => {
        throw DocumentError.Forbidden("Hanya pemilik dokumen yang dapat melakukan aksi ini.");
      });

      // Act & Assert
      await expect(
        useCases.updateDocument(mockDocId, mockUserId, { title: "Hacked Title" })
      ).rejects.toThrow("Hanya pemilik dokumen yang dapat melakukan aksi ini.");

      expect(mockContext.documentRepository.updateMetadata).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar DuplicateTitle jika judul sudah dipakai oleh dokumen personal lain", async () => {
      // Arrange
      const existingDoc = { id: mockDocId, userId: mockUserId, title: "Original Title" };
      const conflictingDoc = { id: "doc-conflict-999", userId: mockUserId, title: "Duplicate Title" };

      mockContext.getDocumentById.mockResolvedValue(existingDoc);
      mockContext.documentRepository.findPersonalByTitle.mockResolvedValue(conflictingDoc);

      // Act & Assert
      await expect(
        useCases.updateDocument(mockDocId, mockUserId, { title: "Duplicate Title" })
      ).rejects.toThrow("Dokumen dengan judul \"Duplicate Title\" sudah ada");

      expect(mockContext.documentRepository.updateMetadata).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar BadRequest jika tipe dokumen tidak diizinkan", async () => {
      // Arrange
      const existingDoc = { id: mockDocId, userId: mockUserId, title: "Doc Title", type: "General" };
      mockContext.getDocumentById.mockResolvedValue(existingDoc);

      // Act & Assert
      await expect(
        useCases.updateDocument(mockDocId, mockUserId, { type: "IllegalType123" })
      ).rejects.toThrow(CommonError);

      expect(mockContext.documentRepository.updateMetadata).not.toHaveBeenCalled();
    });

    it("Boundary Case: mengembalikan dokumen asal tanpa panggil DB jika updates kosong / tidak ada data yang berubah", async () => {
      // Arrange
      const existingDoc = { id: mockDocId, userId: mockUserId, title: "Doc Title", type: "General" };
      mockContext.getDocumentById.mockResolvedValue(existingDoc);

      // Act
      const result = await useCases.updateDocument(mockDocId, mockUserId, {});

      // Assert
      expect(mockContext.documentRepository.updateMetadata).not.toHaveBeenCalled();
      expect(mockContext._invalidateDocsListCache).not.toHaveBeenCalled();
      expect(result).toBe(existingDoc);
    });

    it("Boundary Case: fallback verifikasi kepemilikan via userId jika _verifyOwnership tidak tersedia di context", async () => {
      // Arrange
      const existingDoc = { id: mockDocId, userId: "different-user-999" };
      delete mockContext._verifyOwnership;
      mockContext.getDocumentById.mockResolvedValue(existingDoc);

      // Act & Assert
      await expect(
        useCases.updateDocument(mockDocId, mockUserId, { title: "Title" })
      ).rejects.toThrow("Hanya pemilik dokumen yang dapat melakukan aksi ini.");
    });
  });
});
