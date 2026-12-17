import { jest } from "@jest/globals";
import { DocumentUploadUseCases } from "../../../../src/application/documents/DocumentUploadUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import DocumentError from "../../../../src/errors/DocumentError.js";
import { DOCUMENT_LIMITS, DOCUMENT_TYPES } from "../../../../src/config/constants.js";

describe("DocumentUploadUseCases (Direct Cloud Upload)", () => {
  let useCases;
  let mockContext;
  const VALID_SHA256 = "a".repeat(64);

  beforeEach(() => {
    // -------------------------------------------------------------
    // Arrange: Siapkan mock context
    // -------------------------------------------------------------
    mockContext = {
      _safeDeleteUploadedFile: jest.fn().mockResolvedValue(true),
      _invalidateDocsListCache: jest.fn().mockResolvedValue(true),
      fileStorage: {
        getPresignedUploadUrl: jest.fn().mockResolvedValue("https://b2.example.com/presigned-put-url"),
        checkFileExists: jest.fn().mockResolvedValue({
          exists: true,
          contentLength: 2 * 1024 * 1024, // 2 MB
          etag: '"mock-etag-hash-12345"',
        }),
      },
      versionRepository: {
        findByUserAndHash: jest.fn().mockResolvedValue(null),
      },
      documentRepository: {
        findPersonalByTitle: jest.fn().mockResolvedValue(null),
        createWithFirstVersion: jest.fn().mockResolvedValue({
          id: "doc-new-001",
          title: "Surat Kontrak Vendor",
          status: "draft",
          currentVersionId: "ver-init-001",
        }),
      },
      auditService: {
        log: jest.fn().mockResolvedValue(undefined),
      },
    };

    useCases = new DocumentUploadUseCases(mockContext);
  });

  // =================================================================
  // 1. HAPPY PATH SCENARIOS
  // =================================================================
  describe("Happy Path Scenarios", () => {
    it("berhasil menghasilkan presigned PUT URL untuk file .pdf yang valid", async () => {
      // Arrange
      const userId = "user-123";
      const fileName = "laporan-keuangan.pdf";

      // Act
      const result = await useCases.getPresignedUrl(userId, fileName);

      // Assert
      expect(result).toBeDefined();
      expect(result.uploadUrl).toBe("https://b2.example.com/presigned-put-url");
      expect(result.filePath).toMatch(/^documents\/user-123\/\d+-[a-f0-9]+-laporan-keuangan\.pdf$/);
      expect(mockContext.fileStorage.getPresignedUploadUrl).toHaveBeenCalledWith(
        result.filePath,
        "application/pdf",
        300
      );
    });

    it("berhasil mengonfirmasi upload langsung dan membuat dokumen beserta versi awal di DB", async () => {
      // Arrange
      const userId = "user-123";
      const payload = {
        filePath: "documents/user-123/1700000000-abcd-kontrak.pdf",
        title: "Surat Kontrak Vendor",
        hash: VALID_SHA256,
      };

      // Act
      const result = await useCases.confirmDirectUpload(userId, payload);

      // Assert
      expect(result).toBeDefined();
      expect(result.id).toBe("doc-new-001");
      expect(result.title).toBe("Surat Kontrak Vendor");
      expect(mockContext.documentRepository.createWithFirstVersion).toHaveBeenCalledWith(
        userId,
        "Surat Kontrak Vendor",
        payload.filePath,
        payload.hash,
        DOCUMENT_TYPES.GENERAL
      );
      expect(mockContext._invalidateDocsListCache).toHaveBeenCalledWith(userId);
    });
  });

  // =================================================================
  // 2. NEGATIVE PATH & ERROR HANDLING
  // =================================================================
  describe("Negative Path & Error Handling", () => {
    it("melempar CommonError.BadRequest jika nama file bukan berekstensi .pdf saat getPresignedUrl", async () => {
      // Arrange
      const userId = "user-123";
      const dangerousFileName = "malware.exe";

      // Act & Assert
      await expect(
        useCases.getPresignedUrl(userId, dangerousFileName)
      ).rejects.toThrow("Hanya file berekstensi .pdf yang diperbolehkan.");

      expect(mockContext.fileStorage.getPresignedUploadUrl).not.toHaveBeenCalled();
    });

    it("melempar CommonError.Forbidden jika filePath tidak diawali dengan documents/{userId}/ (Path Traversal / Spoofing Guard)", async () => {
      // Arrange: Mencoba mengklaim file milik user lain
      const userId = "user-123";
      const spoofedPayload = {
        filePath: "documents/victim-999/private-doc.pdf",
        title: "Dokumen Curian",
      };

      // Act & Assert
      await expect(
        useCases.confirmDirectUpload(userId, spoofedPayload)
      ).rejects.toThrow("Akses path dokumen tidak valid.");

      expect(mockContext.fileStorage.checkFileExists).not.toHaveBeenCalled();
    });

    it("melempar CommonError.BadRequest jika hash kosong atau bukan SHA-256 hex 64 karakter", async () => {
      await expect(
        useCases.confirmDirectUpload("user-123", {
          filePath: "documents/user-123/file.pdf",
          title: "Tanpa Hash",
          hash: "short-hash",
        })
      ).rejects.toThrow(/hex SHA-256/);
    });

    it("melempar CommonError.BadRequest jika file fisik belum terunggah ke Backblaze B2", async () => {
      // Arrange
      mockContext.fileStorage.checkFileExists.mockResolvedValue({ exists: false });

      // Act & Assert
      await expect(
        useCases.confirmDirectUpload("user-123", {
          filePath: "documents/user-123/file.pdf",
          title: "Dokumen Belum Upload",
          hash: VALID_SHA256,
        })
      ).rejects.toThrow("File dokumen belum terunggah ke penyimpanan cloud.");
    });

    it("melempar CommonError.BadRequest dan menghapus file jika ukuran file melebihi batas maksimal", async () => {
      // Arrange: Ukuran melebihi PERSONAL_MAX_FILE_SIZE
      mockContext.fileStorage.checkFileExists.mockResolvedValue({
        exists: true,
        contentLength: DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE + 1024, // Over limit
      });

      // Act & Assert
      await expect(
        useCases.confirmDirectUpload("user-123", {
          filePath: "documents/user-123/bigfile.pdf",
          title: "File Raksasa",
          hash: VALID_SHA256,
        })
      ).rejects.toThrow(/Ukuran file melebihi batas maksimal/);

      // Assert: File yang telanjur masuk storage langsung dibersihkan
      expect(mockContext._safeDeleteUploadedFile).toHaveBeenCalledWith("documents/user-123/bigfile.pdf");
      expect(mockContext.documentRepository.createWithFirstVersion).not.toHaveBeenCalled();
    });

    it("melempar DocumentError.AlreadyExists jika hash dokumen sudah pernah diunggah oleh user (Anti-Duplikasi)", async () => {
      // Arrange: Versi dengan hash yang sama sudah ada
      mockContext.versionRepository.findByUserAndHash.mockResolvedValue({
        id: "ver-duplicate-001",
      });

      // Act & Assert
      await expect(
        useCases.confirmDirectUpload("user-123", {
          filePath: "documents/user-123/duplicate.pdf",
          title: "File Kembar",
          hash: VALID_SHA256,
        })
      ).rejects.toThrow(DocumentError);

      expect(mockContext._safeDeleteUploadedFile).toHaveBeenCalledWith("documents/user-123/duplicate.pdf");
    });

    it("melempar DocumentError.DuplicateTitle jika judul dokumen sudah dipakai oleh user", async () => {
      // Arrange: Judul dokumen sudah ada
      mockContext.documentRepository.findPersonalByTitle.mockResolvedValue({
        id: "doc-existing-title",
      });

      // Act & Assert
      await expect(
        useCases.confirmDirectUpload("user-123", {
          filePath: "documents/user-123/newfile.pdf",
          title: "Judul Yang Sama",
          hash: VALID_SHA256,
        })
      ).rejects.toThrow(DocumentError);

      expect(mockContext._safeDeleteUploadedFile).toHaveBeenCalledWith("documents/user-123/newfile.pdf");
    });
  });
});
