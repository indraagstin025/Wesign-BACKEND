import { jest } from "@jest/globals";
import { DocumentTrashUseCases } from "../../../../src/application/documents/DocumentTrashUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import DocumentError from "../../../../src/errors/DocumentError.js";
import { DOCUMENT_TYPES } from "../../../../src/config/constants.js";

describe("DocumentTrashUseCases (Soft Delete, Restore, and Hard Delete)", () => {
  let useCases;
  let mockContext;

  beforeEach(() => {
    // -------------------------------------------------------------
    // Arrange: Mocking all repository & context services
    // -------------------------------------------------------------
    mockContext = {
      _invalidateDocsListCache: jest.fn().mockResolvedValue(true),
      _emitToGroup: jest.fn(),
      _cleanupUploadedFiles: jest.fn().mockResolvedValue({ queued: false, deleted: 3, failed: 0 }),
      documentRepository: {
        findByIdSimple: jest.fn().mockResolvedValue({
          id: "doc-personal-01",
          userId: "user-123",
          title: "Surat Penawaran Bisnis",
          groupId: null,
        }),
        deleteById: jest.fn().mockResolvedValue({ id: "doc-personal-01" }),
        findDeleted: jest.fn().mockResolvedValue({
          documents: [{ id: "doc-personal-01", title: "Surat Penawaran Bisnis" }],
          total: 1,
        }),
        findDeletedById: jest.fn().mockResolvedValue({
          id: "doc-personal-01",
          userId: "user-123",
          title: "Surat Penawaran Bisnis",
          groupId: null,
          type: "standard",
        }),
        restore: jest.fn().mockResolvedValue({
          id: "doc-personal-01",
          status: "pending",
          deletedAt: null,
        }),
        hardDelete: jest.fn().mockResolvedValue({ id: "doc-personal-01" }),
      },
      versionRepository: {
        findAllByDocumentId: jest.fn().mockResolvedValue([
          { id: "ver-1", url: "https://storage/v1.pdf", auditTrailUrl: "https://storage/a1.pdf" },
          { id: "ver-2", url: "https://storage/v2.pdf", auditTrailUrl: null },
        ]),
      },
      auditService: {
        log: jest.fn().mockResolvedValue(undefined),
      },
    };

    useCases = new DocumentTrashUseCases(mockContext);
  });

  // =================================================================
  // 1. HAPPY PATH SCENARIOS
  // =================================================================
  describe("Happy Path Scenarios", () => {
    it("berhasil melakukan soft-delete dokumen pribadi dan menginvalidasi cache", async () => {
      // Arrange
      const documentId = "doc-personal-01";
      const userId = "user-123";

      // Act
      const result = await useCases.deleteDocument(documentId, userId);

      // Assert
      expect(result).toEqual({ message: "Dokumen berhasil dihapus." });
      expect(mockContext.documentRepository.deleteById).toHaveBeenCalledWith(documentId);
      expect(mockContext._invalidateDocsListCache).toHaveBeenCalledWith(userId);
      expect(mockContext.auditService.log).toHaveBeenCalledWith(
        "DELETE_DOCUMENT",
        userId,
        documentId,
        expect.stringContaining("soft delete"),
        null
      );
    });

    it("berhasil me-restore dokumen dari trash milik pengguna sendiri", async () => {
      // Arrange
      const documentId = "doc-personal-01";
      const userId = "user-123";

      // Act
      const result = await useCases.restoreMyDocument(documentId, userId);

      // Assert
      expect(result).toBeDefined();
      expect(result.deletedAt).toBeNull();
      expect(mockContext.documentRepository.restore).toHaveBeenCalledWith(documentId);
      expect(mockContext._invalidateDocsListCache).toHaveBeenCalledWith(userId);
    });

    it("berhasil menghapus permanen (hard delete) dokumen beserta seluruh file versi di background", async () => {
      // Arrange
      const documentId = "doc-personal-01";
      const userId = "user-123";

      // Act
      const result = await useCases.hardDeleteDocument(documentId, userId);

      // Assert
      expect(result).toEqual({ message: "Dokumen berhasil dihapus secara permanen." });
      expect(mockContext.versionRepository.findAllByDocumentId).toHaveBeenCalledWith(documentId);
      expect(mockContext._cleanupUploadedFiles).toHaveBeenCalledWith(
        ["https://storage/v1.pdf", "https://storage/a1.pdf", "https://storage/v2.pdf"],
        `hardDeleteDocument:${documentId}`
      );
      expect(mockContext.documentRepository.hardDelete).toHaveBeenCalledWith(documentId);
    });
  });

  // =================================================================
  // 2. NEGATIVE PATH & ERROR HANDLING
  // =================================================================
  describe("Negative Path & Error Handling", () => {
    it("melempar DocumentError.NotFound saat soft-delete jika dokumen tidak ada", async () => {
      // Arrange
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.deleteDocument("doc-ghost", "user-123")
      ).rejects.toThrow(DocumentError);
    });

    it("melempar DocumentError.Forbidden jika mencoba soft-delete dokumen milik user lain (IDOR Guard)", async () => {
      // Arrange: Dokumen milik user-attacker-999
      mockContext.documentRepository.findByIdSimple.mockResolvedValue({
        id: "doc-personal-01",
        userId: "user-attacker-999",
      });

      // Act & Assert
      await expect(
        useCases.deleteDocument("doc-personal-01", "user-123")
      ).rejects.toThrow(DocumentError);

      expect(mockContext.documentRepository.deleteById).not.toHaveBeenCalled();
    });

    it("melempar CommonError.BadRequest saat me-restore dokumen grup lewat endpoint personal", async () => {
      // Arrange: Dokumen terikat dengan groupId
      mockContext.documentRepository.findDeletedById.mockResolvedValue({
        id: "doc-group-01",
        userId: "user-123",
        groupId: "group-dept-hr",
      });

      // Act & Assert
      await expect(
        useCases.restoreMyDocument("doc-group-01", "user-123")
      ).rejects.toThrow("Dokumen ini milik grup. Restore dari halaman detail grup.");

      expect(mockContext.documentRepository.restore).not.toHaveBeenCalled();
    });

    it("melempar CommonError.BadRequest saat me-restore dokumen paket lewat endpoint personal", async () => {
      // Arrange: Dokumen bertipe PACKAGE_ITEM
      mockContext.documentRepository.findDeletedById.mockResolvedValue({
        id: "doc-pkg-01",
        userId: "user-123",
        groupId: null,
        type: DOCUMENT_TYPES.PACKAGE_ITEM,
      });

      // Act & Assert
      await expect(
        useCases.restoreMyDocument("doc-pkg-01", "user-123")
      ).rejects.toThrow("Dokumen ini bagian dari paket. Restore paketnya untuk memulihkan dokumen.");

      expect(mockContext.documentRepository.restore).not.toHaveBeenCalled();
    });

    it("melempar DocumentError.NotFound saat hard-delete jika dokumen tidak ditemukan di trash", async () => {
      // Arrange: Dokumen tidak ada di trash
      mockContext.documentRepository.findDeletedById.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.hardDeleteDocument("doc-missing", "user-123")
      ).rejects.toThrow("Dokumen tidak ditemukan di trash.");

      expect(mockContext.documentRepository.hardDelete).not.toHaveBeenCalled();
    });
  });
});
