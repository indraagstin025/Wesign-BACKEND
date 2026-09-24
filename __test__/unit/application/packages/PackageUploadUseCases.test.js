import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { PackageUploadUseCases } from "../../../../src/application/packages/PackageUploadUseCases.js";
import { DOCUMENT_LIMITS } from "../../../../src/config/constants.js";

describe("PackageUploadUseCases Unit Tests", () => {
  let documentRepository;
  let packageRepository;
  let fileStorage;
  let uploadPipeline;
  let storageCleaner;
  let accessGuard;
  let hasher;
  let useCases;

  const mockUserId = "user-123";

  beforeEach(() => {
    jest.clearAllMocks();

    documentRepository = {
      createWithFirstVersion: jest.fn(),
      update: jest.fn(),
      deleteById: jest.fn(),
    };

    packageRepository = {
      createPackageWithDocuments: jest.fn(),
    };

    fileStorage = {
      checkFileExists: jest.fn(),
      getBatchPresignedUploadUrls: jest.fn(),
      deleteFile: jest.fn(),
    };

    uploadPipeline = {
      upload: jest.fn(),
    };

    storageCleaner = {
      safeDelete: jest.fn().mockResolvedValue(),
    };

    accessGuard = {
      verifyAccess: jest.fn(),
    };

    hasher = {
      sha256Hex: jest.fn((buf) => `hash-${buf.toString("utf8")}`),
    };

    useCases = new PackageUploadUseCases({
      documentRepository,
      packageRepository,
      fileStorage,
      uploadPipeline,
      storageCleaner,
      accessGuard,
      hasher,
      uploadConcurrency: 2,
    });
  });

  describe("Constructor", () => {
    it("melempar InternalServerError jika dependency wajib tidak lengkap", () => {
      expect(() => new PackageUploadUseCases({})).toThrow(
        "PackageUploadUseCases: documentRepository, packageRepository, dan fileStorage wajib diberikan."
      );
    });
  });

  describe("File Validation & Duplicate Detection", () => {
    it("Negative Path: melempar BadRequest jika files kosong atau bukan array", async () => {
      await expect(
        useCases.createPackageMultiUpload(mockUserId, "Title", "Label", [])
      ).rejects.toThrow("Daftar dokumen paket tidak boleh kosong.");

      await expect(
        useCases.createPackageMultiUpload(mockUserId, "Title", "Label", null)
      ).rejects.toThrow("Daftar dokumen paket tidak boleh kosong.");
    });

    it("Negative Path: melempar BadRequest jika jumlah file melebihi batas maksimal", async () => {
      const tooManyFiles = Array.from(
        { length: DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS + 1 },
        (_, i) => ({
          originalname: `file-${i}.pdf`,
          buffer: Buffer.from(`content-${i}`),
          size: 100,
        })
      );

      await expect(
        useCases.createPackageMultiUpload(mockUserId, "Title", "Label", tooManyFiles)
      ).rejects.toThrow(`Terlalu banyak dokumen dalam satu paket. Maksimal ${DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS} file.`);
    });

    it("Negative Path: melempar BadRequest jika terdapat file kosong atau tanpa buffer", async () => {
      const files = [
        { originalname: "empty.pdf", buffer: null, size: 0 },
      ];

      await expect(
        useCases.createPackageMultiUpload(mockUserId, "Title", "Label", files)
      ).rejects.toThrow("Salah satu file dokumen tidak valid atau kosong.");
    });

    it("Negative Path: melempar BadRequest jika terdapat file duplikat dalam paket upload yang sama", async () => {
      const duplicateContent = Buffer.from("identical-pdf-data");
      const files = [
        { originalname: "file1.pdf", buffer: duplicateContent, size: 20 },
        { originalname: "file2.pdf", buffer: duplicateContent, size: 20 },
      ];

      await expect(
        useCases.createPackageMultiUpload(mockUserId, "Title", "Label", files)
      ).rejects.toThrow('File duplikat dalam paket: "file2.pdf" memiliki konten yang sama dengan "file1.pdf".');
    });
  });

  describe("createPackageMultiUpload", () => {
    it("Happy Path: berhasil mengunggah semua dokumen dan membuat paket", async () => {
      // Arrange
      const files = [
        { originalname: "docA.pdf", buffer: Buffer.from("content-A"), size: 100 },
        { originalname: "docB.pdf", buffer: Buffer.from("content-B"), size: 200 },
      ];

      uploadPipeline.upload
        .mockResolvedValueOnce({ hash: "hash-A", filePath: "documents/user-123/docA.pdf" })
        .mockResolvedValueOnce({ hash: "hash-B", filePath: "documents/user-123/docB.pdf" });

      documentRepository.createWithFirstVersion
        .mockResolvedValueOnce({ id: "doc-1", currentVersionId: "v-1" })
        .mockResolvedValueOnce({ id: "doc-2", currentVersionId: "v-2" });

      const createdPackage = { id: "pkg-1", title: "My Package", label: "Finansial" };
      packageRepository.createPackageWithDocuments.mockResolvedValue(createdPackage);

      // Act
      const result = await useCases.createPackageMultiUpload(mockUserId, "My Package", "Finansial", files);

      // Assert
      expect(result.status).toBe("success");
      expect(result.package).toEqual(createdPackage);
      expect(result.uploaded).toHaveLength(2);
      expect(result.failed).toHaveLength(0);
      expect(packageRepository.createPackageWithDocuments).toHaveBeenCalledWith(
        mockUserId,
        "My Package",
        "Finansial",
        ["v-1", "v-2"]
      );
    });

    it("Partial Success: berhasil membuat paket saat 1 file berhasil dan 1 file gagal validasi", async () => {
      // Arrange
      const files = [
        { originalname: "valid.pdf", buffer: Buffer.from("valid-content"), size: 100 },
        { originalname: "corrupt.pdf", buffer: Buffer.from("corrupt-content"), size: 100 },
      ];

      uploadPipeline.upload
        .mockResolvedValueOnce({ hash: "hash-valid", filePath: "documents/user-123/valid.pdf" })
        .mockRejectedValueOnce(new Error("File PDF terenkripsi"));

      documentRepository.createWithFirstVersion.mockResolvedValueOnce({ id: "doc-1", currentVersionId: "v-1" });

      const createdPackage = { id: "pkg-1", title: "Partial Package", label: "General" };
      packageRepository.createPackageWithDocuments.mockResolvedValue(createdPackage);

      // Act
      const result = await useCases.createPackageMultiUpload(mockUserId, "Partial Package", "General", files);

      // Assert
      expect(result.status).toBe("partial_success");
      expect(result.uploaded).toHaveLength(1);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0].fileName).toBe("corrupt.pdf");
      expect(result.summary.success).toBe(1);
      expect(result.summary.failed).toBe(1);
    });

    it("Negative Path: melempar BadRequest jika SEMUA file gagal diunggah", async () => {
      // Arrange
      const files = [
        { originalname: "bad1.pdf", buffer: Buffer.from("bad1"), size: 50 },
        { originalname: "bad2.pdf", buffer: Buffer.from("bad2"), size: 50 },
      ];

      uploadPipeline.upload
        .mockRejectedValueOnce(new Error("Gagal validasi 1"))
        .mockRejectedValueOnce(new Error("Gagal validasi 2"));

      // Act & Assert
      await expect(
        useCases.createPackageMultiUpload(mockUserId, "Fail Package", "General", files)
      ).rejects.toThrow("Semua file gagal divalidasi. Tidak ada dokumen yang bisa disimpan.");

      expect(packageRepository.createPackageWithDocuments).not.toHaveBeenCalled();
    });

    it("Rollback / Clean up: membersihkan file dan dokumen jika penyimpanan paket di database gagal", async () => {
      // Arrange
      const files = [
        { originalname: "docA.pdf", buffer: Buffer.from("content-A"), size: 100 },
      ];

      uploadPipeline.upload.mockResolvedValueOnce({ hash: "hash-A", filePath: "documents/user-123/docA.pdf" });
      documentRepository.createWithFirstVersion.mockResolvedValueOnce({ id: "doc-1", currentVersionId: "v-1" });
      packageRepository.createPackageWithDocuments.mockRejectedValue(new Error("Database connection lost"));

      // Act & Assert
      await expect(
        useCases.createPackageMultiUpload(mockUserId, "Crash Package", "General", files)
      ).rejects.toThrow("Database connection lost");

      // Verifikasi rollback membersihkan dokumen dan file S3
      expect(documentRepository.update).toHaveBeenCalledWith("doc-1", { currentVersionId: null });
      expect(documentRepository.deleteById).toHaveBeenCalledWith("doc-1");
      expect(storageCleaner.safeDelete).toHaveBeenCalledWith("documents/user-123/docA.pdf");
    });
  });

  describe("getBatchPresignedUrls", () => {
    it("Happy Path: berhasil membuat presigned URLs untuk direct upload batch", async () => {
      // Arrange
      const files = [
        { fileName: "file1.pdf", contentType: "application/pdf" },
        { fileName: "file2.pdf", contentType: "application/pdf" },
      ];

      fileStorage.getBatchPresignedUploadUrls.mockResolvedValue([
        { uploadUrl: "https://b2.com/upload-1" },
        { uploadUrl: "https://b2.com/upload-2" },
      ]);

      // Act
      const result = await useCases.getBatchPresignedUrls(mockUserId, files);

      // Assert
      expect(result.items).toHaveLength(2);
      expect(result.items[0].fileName).toBe("file1.pdf");
      expect(result.items[0].uploadUrl).toBe("https://b2.com/upload-1");
      expect(result.items[0].filePath).toMatch(new RegExp(`^documents/${mockUserId}/`));
    });

    it("Negative Path: melempar BadRequest jika ada file dengan ekstensi bukan PDF", async () => {
      // Arrange
      const files = [
        { fileName: "valid.pdf" },
        { fileName: "malicious.exe" },
      ];

      // Act & Assert
      await expect(useCases.getBatchPresignedUrls(mockUserId, files)).rejects.toThrow(
        "File 'malicious.exe' tidak didukung. Hanya file PDF yang diperbolehkan."
      );
    });

    it("Negative Path: melempar BadRequest jika nama file tidak valid", async () => {
      // Arrange
      const files = [{ fileName: "" }];

      // Act & Assert
      await expect(useCases.getBatchPresignedUrls(mockUserId, files)).rejects.toThrow(
        "Setiap file harus memiliki nama file ('fileName') yang valid."
      );
    });
  });

  describe("confirmPackageDirectUpload", () => {
    it("Happy Path: berhasil mengonfirmasi direct upload setelah verifikasi file di cloud", async () => {
      // Arrange
      const validPath = `documents/${mockUserId}/1234-contract.pdf`;
      const payload = {
        title: "Paket Kontrak",
        label: "Legal",
        documents: [
          { fileName: "contract.pdf", filePath: validPath, hash: "hash-c" },
        ],
      };

      fileStorage.checkFileExists.mockResolvedValue({
        exists: true,
        contentLength: 1024,
        etag: '"hash-c"',
      });

      documentRepository.createWithFirstVersion.mockResolvedValue({
        id: "doc-1",
        currentVersionId: "v-1",
      });

      const mockPkg = { id: "pkg-1", title: "Paket Kontrak" };
      packageRepository.createPackageWithDocuments.mockResolvedValue(mockPkg);

      // Act
      const result = await useCases.confirmPackageDirectUpload(mockUserId, payload);

      // Assert
      expect(result.status).toBe("success");
      expect(result.uploaded).toHaveLength(1);
      expect(result.failed).toHaveLength(0);
      expect(fileStorage.checkFileExists).toHaveBeenCalledWith(validPath);
      expect(documentRepository.createWithFirstVersion).toHaveBeenCalledWith(
        mockUserId,
        "contract.pdf",
        validPath,
        "hash-c",
        "PackageItem"
      );
    });

    it("Security Check (Anti-BOLA / Path Traversal): menolak file yang tidak berada di folder user", async () => {
      // Arrange: filePath milik user lain
      const stolenPath = "documents/other-user-999/secret.pdf";
      const payload = {
        title: "Stolen Package",
        documents: [{ fileName: "secret.pdf", filePath: stolenPath }],
      };

      // Act & Assert
      await expect(useCases.confirmPackageDirectUpload(mockUserId, payload)).rejects.toThrow(
        "Semua file dokumen gagal diverifikasi atau disimpan."
      );

      expect(fileStorage.checkFileExists).not.toHaveBeenCalled();
    });

    it("Negative Path: mencatat kegagalan jika file belum ada di cloud (FILE_NOT_FOUND)", async () => {
      // Arrange
      const validPath = `documents/${mockUserId}/missing.pdf`;
      const payload = {
        title: "Missing Package",
        documents: [{ fileName: "missing.pdf", filePath: validPath }],
      };

      fileStorage.checkFileExists.mockResolvedValue({ exists: false });

      // Act & Assert
      await expect(useCases.confirmPackageDirectUpload(mockUserId, payload)).rejects.toThrow(
        "Semua file dokumen gagal diverifikasi atau disimpan."
      );
    });

    it("Negative Path: menolak dan menghapus file jika ukuran file melebihi batas maksimum", async () => {
      // Arrange
      const validPath = `documents/${mockUserId}/giant.pdf`;
      const payload = {
        title: "Giant Package",
        documents: [{ fileName: "giant.pdf", filePath: validPath }],
      };

      fileStorage.checkFileExists.mockResolvedValue({
        exists: true,
        contentLength: DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE + 1024,
      });

      // Act & Assert
      await expect(useCases.confirmPackageDirectUpload(mockUserId, payload)).rejects.toThrow(
        "Semua file dokumen gagal diverifikasi atau disimpan."
      );

      expect(storageCleaner.safeDelete).toHaveBeenCalledWith(validPath);
    });
  });
});
