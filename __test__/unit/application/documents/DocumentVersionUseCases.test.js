import { jest } from "@jest/globals";
import { DocumentVersionUseCases } from "../../../../src/application/documents/DocumentVersionUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import DocumentError from "../../../../src/errors/DocumentError.js";

describe("DocumentVersionUseCases (Versioning & Rollback)", () => {
  let useCases;
  let mockContext;

  beforeEach(() => {
    // -------------------------------------------------------------
    // Arrange: Mocking context dependencies (Clean isolation)
    // -------------------------------------------------------------
    mockContext = {
      getDocumentById: jest.fn().mockResolvedValue({
        id: "doc-100",
        userId: "user-123",
        currentVersionId: "ver-current",
        title: "Dokumen Perjanjian Kerjasama",
        groupId: null,
      }),
      _verifyAccess: jest.fn().mockResolvedValue(true),
      _safeDeleteUploadedFile: jest.fn().mockResolvedValue(true),
      _cleanupUploadedFiles: jest.fn().mockResolvedValue({ queued: false, deleted: 1, failed: 0 }),
      _invalidateDocsListCache: jest.fn().mockResolvedValue(true),
      _emitToGroup: jest.fn(),
      versionRepository: {
        findMetadataById: jest.fn().mockResolvedValue({
          id: "ver-old",
          documentId: "doc-100",
          url: "https://storage.example.com/old-doc.pdf",
        }),
        countByDocumentId: jest.fn().mockResolvedValue(3),
        deleteById: jest.fn().mockResolvedValue({ id: "ver-old" }),
        findRollbackCandidatesByDocumentId: jest.fn().mockResolvedValue([
          { id: "ver-v1", versionNumber: 1 },
          { id: "ver-v2", versionNumber: 2 },
          { id: "ver-v3", versionNumber: 3 },
        ]),
      },
      documentRepository: {
        rollbackToVersion: jest.fn().mockResolvedValue({
          updatedDoc: {
            id: "doc-100",
            currentVersionId: "ver-v1",
            title: "Dokumen Perjanjian Kerjasama",
            groupId: null,
          },
          removedFileUrls: [
            "https://storage.example.com/v2.pdf",
            "https://storage.example.com/v3.pdf",
          ],
        }),
      },
      auditService: {
        log: jest.fn().mockResolvedValue(undefined),
      },
    };

    useCases = new DocumentVersionUseCases(mockContext);
  });

  // =================================================================
  // 1. HAPPY PATH SCENARIOS
  // =================================================================
  describe("Happy Path Scenarios", () => {
    it("berhasil menghapus versi dokumen yang tidak aktif dan membersihkan file storage", async () => {
      // Arrange
      const documentId = "doc-100";
      const versionId = "ver-old";
      const userId = "user-123";

      // Act
      const result = await useCases.deleteVersion(documentId, versionId, userId);

      // Assert
      expect(result).toEqual({ message: "Versi dokumen berhasil dihapus." });
      expect(mockContext.versionRepository.deleteById).toHaveBeenCalledWith("ver-old");
      expect(mockContext._cleanupUploadedFiles).toHaveBeenCalledWith(
        ["https://storage.example.com/old-doc.pdf"],
        "deleteVersion:ver-old"
      );
      expect(mockContext.auditService.log).toHaveBeenCalledWith(
        "DELETE_VERSION",
        userId,
        documentId,
        expect.stringContaining("Menghapus versi ver-old"),
        null
      );
    });

    it("berhasil melakukan rollback dokumen ke versi asli V1 dan membersihkan versi turunan", async () => {
      // Arrange
      const documentId = "doc-100";
      const targetVersionId = "ver-v1";
      const userId = "user-123";

      // Act
      const result = await useCases.useOldVersion(documentId, targetVersionId, userId);

      // Assert
      expect(result).toBeDefined();
      expect(result.currentVersionId).toBe("ver-v1");
      expect(mockContext.documentRepository.rollbackToVersion).toHaveBeenCalledWith(
        documentId,
        {
          targetVersionId: "ver-v1",
          removedVersionIds: ["ver-v2", "ver-v3"],
        }
      );
      expect(mockContext._cleanupUploadedFiles).toHaveBeenCalledWith(
        ["https://storage.example.com/v2.pdf", "https://storage.example.com/v3.pdf"],
        `useOldVersion:${documentId}`
      );
      expect(mockContext._invalidateDocsListCache).toHaveBeenCalledWith(userId);
      expect(mockContext.auditService.log).toHaveBeenCalledWith(
        "ROLLBACK_DOCUMENT_VERSION",
        userId,
        documentId,
        expect.stringContaining("Rollback dokumen"),
        null
      );
    });

    it("memancarkan event socket group_document_update jika dokumen merupakan dokumen grup saat rollback", async () => {
      // Arrange: Dokumen grup
      mockContext.documentRepository.rollbackToVersion.mockResolvedValue({
        updatedDoc: {
          id: "doc-100",
          groupId: "group-dept-legal",
          currentVersionId: "ver-v1",
          title: "SOP Hukum",
        },
        removedFileUrls: [],
      });

      // Act
      await useCases.useOldVersion("doc-100", "ver-v1", "user-123");

      // Assert
      expect(mockContext._emitToGroup).toHaveBeenCalledWith(
        "group-dept-legal",
        "group_document_update",
        expect.objectContaining({
          action: "rollback_version",
          documentId: "doc-100",
        })
      );
    });
  });

  // =================================================================
  // 2. NEGATIVE PATH & ERROR HANDLING
  // =================================================================
  describe("Negative Path & Error Handling", () => {
    it("melempar DocumentError.InvalidVersion jika metadata versi tidak ditemukan", async () => {
      // Arrange
      mockContext.versionRepository.findMetadataById.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.deleteVersion("doc-100", "ver-ghost", "user-123")
      ).rejects.toThrow(DocumentError);
    });

    it("melempar DocumentError.InvalidVersion jika versi bukan milik documentId yang diminta", async () => {
      // Arrange: Versi terdaftar di dokumen lain (doc-999)
      mockContext.versionRepository.findMetadataById.mockResolvedValue({
        id: "ver-alien",
        documentId: "doc-999",
      });

      // Act & Assert
      await expect(
        useCases.deleteVersion("doc-100", "ver-alien", "user-123")
      ).rejects.toThrow(DocumentError);
    });

    it("melempar DocumentError.DeleteActiveVersionFailed jika mencoba menghapus versi yang sedang aktif (P2003 Prevention)", async () => {
      // Arrange: Target version sama dengan currentVersionId
      mockContext.versionRepository.findMetadataById.mockResolvedValue({
        id: "ver-current",
        documentId: "doc-100",
      });

      // Act & Assert
      await expect(
        useCases.deleteVersion("doc-100", "ver-current", "user-123")
      ).rejects.toThrow(DocumentError);

      expect(mockContext.versionRepository.deleteById).not.toHaveBeenCalled();
    });

    it("melempar CommonError.BadRequest jika mencoba menghapus satu-satunya versi yang tersisa", async () => {
      // Arrange: Dokumen hanya punya 1 versi
      mockContext.versionRepository.countByDocumentId.mockResolvedValue(1);

      // Act & Assert
      await expect(
        useCases.deleteVersion("doc-100", "ver-old", "user-123")
      ).rejects.toThrow(CommonError);

      expect(mockContext.versionRepository.deleteById).not.toHaveBeenCalled();
    });

    it("melempar CommonError.BadRequest jika mencoba rollback ke versi selain V1 (misal V2)", async () => {
      // Arrange: User meminta rollback ke ver-v2, padahal ver-v1 adalah versi asli
      // Act & Assert
      await expect(
        useCases.useOldVersion("doc-100", "ver-v2", "user-123")
      ).rejects.toThrow("Hanya dapat melakukan rollback ke versi Asli (V1).");

      expect(mockContext.documentRepository.rollbackToVersion).not.toHaveBeenCalled();
    });

    it("Security (K-01): menolak non-owner menghapus versi atau rollback dokumen personal", async () => {
      mockContext.getDocumentById.mockResolvedValue({
        id: "doc-100",
        userId: "owner-999",
        currentVersionId: "ver-current",
        groupId: null,
        status: "pending",
      });

      await expect(
        useCases.deleteVersion("doc-100", "ver-old", "signer-123")
      ).rejects.toThrow("Anda tidak memiliki izin menghapus versi ini.");

      await expect(
        useCases.useOldVersion("doc-100", "ver-v1", "signer-123")
      ).rejects.toThrow("Anda tidak memiliki akses membatalkan dokumen ini.");
    });

    it("Security (H-03): menolak hapus versi bertanda tangan atau rollback dokumen yang sudah completed", async () => {
      mockContext.versionRepository.findMetadataById.mockResolvedValueOnce({
        id: "ver-signed",
        documentId: "doc-100",
        url: "https://storage.example.com/signed.pdf",
        signedFileHash: "abc123signedhash",
      });

      await expect(
        useCases.deleteVersion("doc-100", "ver-signed", "user-123")
      ).rejects.toThrow("Versi dokumen yang sudah bertanda tangan kriptografis tidak dapat dihapus.");

      mockContext.getDocumentById.mockResolvedValueOnce({
        id: "doc-100",
        userId: "user-123",
        currentVersionId: "ver-v2",
        status: "completed",
      });

      await expect(
        useCases.useOldVersion("doc-100", "ver-v1", "user-123")
      ).rejects.toThrow("Dokumen yang sudah final atau sedang difinalisasi tidak dapat di-rollback.");
    });
  });
});
