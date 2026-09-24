import { jest } from "@jest/globals";
import { DocumentFileUrlUseCases } from "../../../../src/application/documents/DocumentFileUrlUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import DocumentError from "../../../../src/errors/DocumentError.js";

describe("DocumentFileUrlUseCases (File Access & Presigned Download URLs)", () => {
  let useCases;
  let mockContext;

  beforeEach(() => {
    // -------------------------------------------------------------
    // Arrange: Mocking context dependencies
    // -------------------------------------------------------------
    mockContext = {
      getDocumentById: jest.fn().mockResolvedValue({
        id: "doc-001",
        userId: "user-123",
        title: "Perjanjian Kerahasiaan (NDA)",
        currentVersionId: "ver-001",
        currentVersion: {
          id: "ver-001",
          url: "documents/user-123/nda-v1.pdf",
          auditTrailUrl: "audit-trails/user-123/audit-v1.pdf",
        },
      }),
      versionRepository: {
        findMetadataById: jest.fn().mockResolvedValue({
          id: "ver-001",
          documentId: "doc-001",
          versionNumber: 1,
          url: "documents/user-123/nda-v1.pdf",
        }),
      },
      fileStorage: {
        getSignedUrl: jest.fn().mockImplementation((path, ttl, filename) =>
          Promise.resolve(`https://storage.example.com/download?file=${path}&name=${filename || ""}`)
        ),
      },
    };

    useCases = new DocumentFileUrlUseCases(mockContext);
  });

  // =================================================================
  // 1. HAPPY PATH SCENARIOS
  // =================================================================
  describe("Happy Path Scenarios", () => {
    it("berhasil menghasilkan signed URL untuk preview file versi aktif", async () => {
      // Arrange
      const documentId = "doc-001";
      const userId = "user-123";

      // Act
      const result = await useCases.getDocumentFileUrl(documentId, userId, false);

      // Assert
      expect(result).toContain("https://storage.example.com/download");
      expect(mockContext.fileStorage.getSignedUrl).toHaveBeenCalledWith(
        "documents/user-123/nda-v1.pdf",
        expect.any(Number),
        null
      );
    });

    it("berhasil menghasilkan signed URL download dengan nama file yang disanitasi", async () => {
      // Arrange
      const documentId = "doc-001";
      const userId = "user-123";

      // Act
      const result = await useCases.getDocumentFileUrl(documentId, userId, true);

      // Assert
      expect(result).toBeDefined();
      expect(mockContext.fileStorage.getSignedUrl).toHaveBeenCalledWith(
        "documents/user-123/nda-v1.pdf",
        expect.any(Number),
        expect.stringContaining("Perjanjian")
      );
    });

    it("berhasil mengambil signed URL untuk versi dokumen tertentu (spesifik)", async () => {
      // Arrange
      const documentId = "doc-001";
      const versionId = "ver-001";
      const userId = "user-123";

      // Act
      const result = await useCases.getVersionFileUrl(documentId, versionId, userId, true);

      // Assert
      expect(result).toBeDefined();
      expect(mockContext.versionRepository.findMetadataById).toHaveBeenCalledWith(versionId);
      expect(mockContext.fileStorage.getSignedUrl).toHaveBeenCalledWith(
        "documents/user-123/nda-v1.pdf",
        expect.any(Number),
        expect.stringContaining("v1")
      );
    });

    it("berhasil mengambil audit trail URL dokumen jika tersedia", async () => {
      // Arrange
      const documentId = "doc-001";
      const userId = "user-123";

      // Act
      const result = await useCases.getAuditTrailUrl(documentId, userId);

      // Assert
      expect(result).toBeDefined();
      expect(result).toContain("audit-v1.pdf");
    });
  });

  // =================================================================
  // 2. NEGATIVE PATH & ERROR HANDLING
  // =================================================================
  describe("Negative Path & Error Handling", () => {
    it("melempar CommonError.BadRequest jika dokumen belum memiliki versi aktif", async () => {
      // Arrange
      mockContext.getDocumentById.mockResolvedValue({
        id: "doc-001",
        userId: "user-123",
        currentVersionId: null,
        currentVersion: null,
      });

      // Act & Assert
      await expect(
        useCases.getDocumentFileUrl("doc-001", "user-123")
      ).rejects.toThrow("Dokumen tidak memiliki versi aktif.");

      expect(mockContext.fileStorage.getSignedUrl).not.toHaveBeenCalled();
    });

    it("melempar DocumentError.InvalidVersion jika metadata versi spesifik tidak ditemukan", async () => {
      // Arrange
      mockContext.versionRepository.findMetadataById.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.getVersionFileUrl("doc-001", "ver-missing", "user-123")
      ).rejects.toThrow(DocumentError);
    });

    it("melempar DocumentError.InvalidVersion jika versi yang diminta milik dokumen lain", async () => {
      // Arrange
      mockContext.versionRepository.findMetadataById.mockResolvedValue({
        id: "ver-001",
        documentId: "doc-OTHER-999",
      });

      // Act & Assert
      await expect(
        useCases.getVersionFileUrl("doc-001", "ver-001", "user-123")
      ).rejects.toThrow(DocumentError);
    });

    it("melempar CommonError.NotFound jika audit trail tidak tersedia pada dokumen", async () => {
      // Arrange
      mockContext.getDocumentById.mockResolvedValue({
        id: "doc-001",
        userId: "user-123",
        currentVersion: {
          auditTrailUrl: null, // Kosong
        },
      });

      // Act & Assert
      await expect(
        useCases.getAuditTrailUrl("doc-001", "user-123")
      ).rejects.toThrow("Audit trail tidak tersedia untuk dokumen ini.");
    });
  });
});
