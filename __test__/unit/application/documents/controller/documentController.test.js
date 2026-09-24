import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { createDocumentController } from "../../../../../src/controllers/documentController.js";
import CommonError from "../../../../../src/errors/CommonError.js";
import { DOCUMENT_FILE_MODE, USER_ALLOWED_DOCUMENT_TYPES } from "../../../../../src/config/constants.js";

describe("DocumentController (Personal Documents)", () => {
  let controller;
  let mockDocumentService;
  let mockReq;
  let mockRes;

  const validUuid = "11111111-1111-4111-8111-111111111111";
  const validVersionUuid = "22222222-2222-4222-8222-222222222222";
  const mockUserId = "user-123";

  beforeEach(() => {
    mockDocumentService = {
      createDocument: jest.fn(),
      getPresignedUrl: jest.fn(),
      confirmDirectUpload: jest.fn(),
      getAllDocuments: jest.fn(),
      getDocumentById: jest.fn(),
      updateDocument: jest.fn(),
      deleteDocument: jest.fn(),
      getDocumentHistory: jest.fn(),
      useOldVersion: jest.fn(),
      deleteVersion: jest.fn(),
      getDocumentFileUrl: jest.fn(),
      getVersionFileUrl: jest.fn(),
      getMyDeletedDocuments: jest.fn(),
      restoreMyDocument: jest.fn(),
      hardDeleteDocument: jest.fn(),
      getAuditTrailUrl: jest.fn(),
    };

    controller = createDocumentController(mockDocumentService);

    mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };

    mockReq = {
      user: { id: mockUserId },
      params: {},
      query: {},
      body: {},
      headers: {},
    };
  });

  describe("createDocument", () => {
    it("Happy Path: berhasil mengunggah dokumen baru (201 Created)", async () => {
      // Arrange
      mockReq.file = {
        originalname: "kontrak.pdf",
        size: 1024,
        mimetype: "application/pdf",
        buffer: Buffer.from("pdf-content"),
      };
      mockReq.body = { title: "Surat Kontrak", type: "General" };

      const createdDoc = { id: validUuid, title: "Surat Kontrak" };
      mockDocumentService.createDocument.mockResolvedValue(createdDoc);

      // Act
      await controller.createDocument(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen berhasil diunggah.",
          data: createdDoc,
        })
      );
      expect(mockDocumentService.createDocument).toHaveBeenCalledWith(
        mockUserId,
        mockReq.file,
        "Surat Kontrak",
        "General"
      );
    });

    it("Negative Path: melempar BadRequest jika file dokumen tidak disertakan", async () => {
      // Arrange
      mockReq.file = null;
      mockReq.body = { title: "Judul Tanpa File" };

      // Act & Assert
      await expect(controller.createDocument(mockReq, mockRes)).rejects.toThrow(
        "File dokumen wajib diunggah"
      );
    });

    it("Negative Path: melempar BadRequest jika judul kosong atau hanya spasi", async () => {
      // Arrange
      mockReq.file = { originalname: "file.pdf", buffer: Buffer.from("abc") };
      mockReq.body = { title: "   " };

      // Act & Assert
      await expect(controller.createDocument(mockReq, mockRes)).rejects.toThrow(
        "Judul dokumen wajib diisi."
      );
    });
  });

  describe("getPresignedUploadUrl", () => {
    it("Happy Path: berhasil membuat presigned upload URL", async () => {
      // Arrange
      mockReq.body = { fileName: "dokumen.pdf", contentType: "application/pdf" };
      const mockTicket = { uploadUrl: "https://b2.storage/upload", filePath: "docs/123.pdf" };
      mockDocumentService.getPresignedUrl.mockResolvedValue(mockTicket);

      // Act
      await controller.getPresignedUploadUrl(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: mockTicket,
        })
      );
      expect(mockDocumentService.getPresignedUrl).toHaveBeenCalledWith(
        mockUserId,
        "dokumen.pdf",
        "application/pdf"
      );
    });

    it("Negative Path: melempar BadRequest jika fileName tidak diisi", async () => {
      // Arrange
      mockReq.body = { contentType: "application/pdf" };

      // Act & Assert
      await expect(controller.getPresignedUploadUrl(mockReq, mockRes)).rejects.toThrow(
        "Field 'fileName' wajib diisi."
      );
    });
  });

  describe("confirmDirectUpload", () => {
    it("Happy Path: berhasil konfirmasi direct upload (201 Created)", async () => {
      // Arrange
      mockReq.body = {
        filePath: "documents/user-1/file.pdf",
        title: "Dokumen B2",
        type: "General",
        hash: "hash123",
      };
      const confirmedDoc = { id: validUuid, title: "Dokumen B2" };
      mockDocumentService.confirmDirectUpload.mockResolvedValue(confirmedDoc);

      // Act
      await controller.confirmDirectUpload(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen berhasil disimpan.",
          data: confirmedDoc,
        })
      );
      expect(mockDocumentService.confirmDirectUpload).toHaveBeenCalledWith(mockUserId, {
        filePath: "documents/user-1/file.pdf",
        title: "Dokumen B2",
        type: "General",
        hash: "hash123",
      });
    });

    it("Negative Path: melempar BadRequest jika filePath atau title tidak ada", async () => {
      // Arrange
      mockReq.body = { title: "Title" }; // missing filePath

      // Act & Assert
      await expect(controller.confirmDirectUpload(mockReq, mockRes)).rejects.toThrow(
        "Field 'filePath' wajib diisi."
      );
    });
  });

  describe("getAllDocuments & getDocumentTypes", () => {
    it("getAllDocuments: berhasil mengambil daftar dokumen dengan search & status", async () => {
      // Arrange
      mockReq.query = { search: "kontrak", status: "PENDING", page: "2", limit: "5" };
      mockDocumentService.getAllDocuments.mockResolvedValue({
        data: [{ id: validUuid }],
        meta: { total: 1, page: 2, limit: 5, totalPages: 1 },
      });

      // Act
      await controller.getAllDocuments(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockDocumentService.getAllDocuments).toHaveBeenCalledWith(
        mockUserId,
        "kontrak",
        2,
        5,
        "PENDING"
      );
    });

    it("getDocumentTypes: mengembalikan tipe dokumen yang diizinkan", async () => {
      // Act
      await controller.getDocumentTypes(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: USER_ALLOWED_DOCUMENT_TYPES,
        })
      );
    });
  });

  describe("getDocumentById & updateDocument & deleteDocument", () => {
    it("getDocumentById: berhasil mengambil dokumen dengan ID valid", async () => {
      // Arrange
      mockReq.params = { id: validUuid };
      const doc = { id: validUuid, title: "Laporan" };
      mockDocumentService.getDocumentById.mockResolvedValue(doc);

      // Act
      await controller.getDocumentById(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockDocumentService.getDocumentById).toHaveBeenCalledWith(validUuid, mockUserId);
    });

    it("getDocumentById: melempar BadRequest jika format ID bukan UUID valid", async () => {
      // Arrange
      mockReq.params = { id: "invalid-uuid-123" };

      // Act & Assert
      await expect(controller.getDocumentById(mockReq, mockRes)).rejects.toThrow(CommonError);
    });

    it("updateDocument: whitelist hanya field title & type, mencegah mass assignment", async () => {
      // Arrange
      mockReq.params = { id: validUuid };
      mockReq.body = {
        title: "Judul Baru",
        type: "Surat Perjanjian",
        userId: "hacked-user-id", // Disallowed field
        groupId: "hacked-group-id", // Disallowed field
      };
      const updated = { id: validUuid, title: "Judul Baru", type: "Surat Perjanjian" };
      mockDocumentService.updateDocument.mockResolvedValue(updated);

      // Act
      await controller.updateDocument(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.updateDocument).toHaveBeenCalledWith(validUuid, mockUserId, {
        title: "Judul Baru",
        type: "Surat Perjanjian",
      });
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });

    it("deleteDocument: memanggil documentService.deleteDocument", async () => {
      // Arrange
      mockReq.params = { id: validUuid };

      // Act
      await controller.deleteDocument(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.deleteDocument).toHaveBeenCalledWith(validUuid, mockUserId, mockReq);
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });
  });

  describe("Version Operations (history, useOldVersion, deleteVersion)", () => {
    it("getDocumentHistory: berhasil mengambil riwayat versi", async () => {
      // Arrange
      mockReq.params = { documentId: validUuid };
      mockDocumentService.getDocumentHistory.mockResolvedValue([{ versionNumber: 1 }]);

      // Act
      await controller.getDocumentHistory(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.getDocumentHistory).toHaveBeenCalledWith(validUuid, mockUserId);
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });

    it("useOldVersion: berhasil memulihkan ke versi lama", async () => {
      // Arrange
      mockReq.params = { documentId: validUuid, versionId: validVersionUuid };
      mockDocumentService.useOldVersion.mockResolvedValue({ id: validUuid, currentVersionId: validVersionUuid });

      // Act
      await controller.useOldVersion(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.useOldVersion).toHaveBeenCalledWith(
        validUuid,
        validVersionUuid,
        mockUserId,
        mockReq
      );
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });

    it("deleteVersion: berhasil menghapus versi dokumen spesifik", async () => {
      // Arrange
      mockReq.params = { documentId: validUuid, versionId: validVersionUuid };

      // Act
      await controller.deleteVersion(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.deleteVersion).toHaveBeenCalledWith(
        validUuid,
        validVersionUuid,
        mockUserId,
        mockReq
      );
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });
  });

  describe("File URL Endpoints (view, download, audit-trail)", () => {
    it("getDocumentFile: mengembalikan mode VIEW secara default", async () => {
      // Arrange
      mockReq.params = { id: validUuid };
      mockDocumentService.getDocumentFileUrl.mockResolvedValue("https://b2.storage/doc.pdf");

      // Act
      await controller.getDocumentFile(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.getDocumentFileUrl).toHaveBeenCalledWith(validUuid, mockUserId, false);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            url: "https://b2.storage/doc.pdf",
            mode: DOCUMENT_FILE_MODE.VIEW,
          },
        })
      );
    });

    it("getDocumentFile: mengembalikan mode DOWNLOAD jika purpose=download", async () => {
      // Arrange
      mockReq.params = { id: validUuid };
      mockReq.query = { purpose: DOCUMENT_FILE_MODE.DOWNLOAD };
      mockDocumentService.getDocumentFileUrl.mockResolvedValue("https://b2.storage/doc-dl.pdf");

      // Act
      await controller.getDocumentFile(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.getDocumentFileUrl).toHaveBeenCalledWith(validUuid, mockUserId, true);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            url: "https://b2.storage/doc-dl.pdf",
            mode: DOCUMENT_FILE_MODE.DOWNLOAD,
          },
        })
      );
    });

    it("getVersionFile: mengambil signed URL untuk versi spesifik", async () => {
      // Arrange
      mockReq.params = { documentId: validUuid, versionId: validVersionUuid };
      mockDocumentService.getVersionFileUrl.mockResolvedValue("https://b2.storage/v1.pdf");

      // Act
      await controller.getVersionFile(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.getVersionFileUrl).toHaveBeenCalledWith(
        validUuid,
        validVersionUuid,
        mockUserId,
        false
      );
    });

    it("getAuditTrail: berhasil mengambil signed URL audit trail", async () => {
      // Arrange
      mockReq.params = { documentId: validUuid };
      mockDocumentService.getAuditTrailUrl.mockResolvedValue("https://b2.storage/audit.pdf");

      // Act
      await controller.getAuditTrail(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.getAuditTrailUrl).toHaveBeenCalledWith(validUuid, mockUserId);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { url: "https://b2.storage/audit.pdf" },
        })
      );
    });
  });

  describe("Trash & Restore Operations", () => {
    it("getMyTrash: berhasil mengambil daftar dokumen terhapus di tong sampah", async () => {
      // Arrange
      mockReq.query = { page: "1", limit: "10" };
      mockDocumentService.getMyDeletedDocuments.mockResolvedValue({ data: [] });

      // Act
      await controller.getMyTrash(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.getMyDeletedDocuments).toHaveBeenCalledWith(mockUserId, {
        page: 1,
        limit: 10,
      });
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });

    it("restoreMyDocument: berhasil memulihkan dokumen dari trash", async () => {
      // Arrange
      mockReq.params = { documentId: validUuid };
      mockDocumentService.restoreMyDocument.mockResolvedValue({ id: validUuid, deletedAt: null });

      // Act
      await controller.restoreMyDocument(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.restoreMyDocument).toHaveBeenCalledWith(validUuid, mockUserId);
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });

    it("hardDeleteMyDocument: berhasil menghapus permanen dokumen dari trash", async () => {
      // Arrange
      mockReq.params = { documentId: validUuid };
      mockDocumentService.hardDeleteDocument.mockResolvedValue({ count: 1 });

      // Act
      await controller.hardDeleteMyDocument(mockReq, mockRes);

      // Assert
      expect(mockDocumentService.hardDeleteDocument).toHaveBeenCalledWith(validUuid, mockUserId, mockReq);
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });
  });
});
