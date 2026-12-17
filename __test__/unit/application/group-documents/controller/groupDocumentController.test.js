import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { createGroupDocumentController } from "../../../../../src/controllers/groupDocumentController.js";
import GroupError from "../../../../../src/errors/GroupError.js";

describe("groupDocumentController", () => {
  let controller;
  let mockGroupDocumentService;
  let mockIo;
  let mockReq;
  let mockRes;

  const validGroupId = 10;
  const validDocumentId = "11111111-1111-4111-8111-111111111111";
  const validSha256 = "a".repeat(64);
  const mockUserId = "user-uploader-1";

  beforeEach(() => {
    mockGroupDocumentService = {
      createGroupDocument: jest.fn(),
      getGroupDocumentPresignedUrl: jest.fn(),
      confirmGroupDocumentDirectUpload: jest.fn(),
      assignDocumentToGroup: jest.fn(),
      unassignDocumentFromGroup: jest.fn(),
      updateGroupDocumentSigners: jest.fn(),
      deleteGroupDocument: jest.fn(),
      getGroupDocumentDetail: jest.fn(),
      finalizeGroupDocument: jest.fn(),
      getDeletedGroupDocuments: jest.fn(),
      restoreGroupDocument: jest.fn(),
    };

    mockIo = {
      to: jest.fn().mockReturnThis(),
      emit: jest.fn(),
    };

    controller = createGroupDocumentController(mockGroupDocumentService, mockIo);

    mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };

    mockReq = {
      user: { id: mockUserId },
      params: { groupId: String(validGroupId) },
      query: {},
      body: {},
      headers: {},
      get: jest.fn().mockReturnValue(null),
    };
  });

  describe("uploadGroupDocument", () => {
    it("Happy Path: berhasil mengunggah dokumen baru ke grup (201 Created)", async () => {
      // Arrange
      mockReq.file = {
        originalname: "laporan.pdf",
        size: 2048,
        mimetype: "application/pdf",
        buffer: Buffer.from("pdf-data"),
      };
      mockReq.body = {
        title: "Laporan Keuangan",
        signerUserIds: ["user-2", "user-3"],
      };

      const expectedDoc = { id: validDocumentId, title: "Laporan Keuangan", groupId: validGroupId };
      mockGroupDocumentService.createGroupDocument.mockResolvedValue(expectedDoc);

      // Act
      await controller.uploadGroupDocument(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen grup berhasil diunggah.",
          data: expectedDoc,
        })
      );
      expect(mockGroupDocumentService.createGroupDocument).toHaveBeenCalledWith(
        mockUserId,
        validGroupId,
        mockReq.file,
        "Laporan Keuangan",
        ["user-2", "user-3"]
      );
    });

    it("Happy Path: berhasil memproses signerUserIds berformat JSON string", async () => {
      // Arrange
      mockReq.file = {
        originalname: "sop.pdf",
        size: 1024,
        mimetype: "application/pdf",
        buffer: Buffer.from("pdf-data"),
      };
      mockReq.body = {
        title: "SOP Operasional",
        signerUserIds: JSON.stringify(["user-a", "user-b"]),
      };

      const expectedDoc = { id: validDocumentId, title: "SOP Operasional" };
      mockGroupDocumentService.createGroupDocument.mockResolvedValue(expectedDoc);

      // Act
      await controller.uploadGroupDocument(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockGroupDocumentService.createGroupDocument).toHaveBeenCalledWith(
        mockUserId,
        validGroupId,
        mockReq.file,
        "SOP Operasional",
        ["user-a", "user-b"]
      );
    });

    it("Negative Path: melempar error jika file tidak disertakan", async () => {
      // Arrange
      mockReq.file = null;
      mockReq.body = { title: "Dokumen Tanpa File" };

      // Act & Assert
      await expect(controller.uploadGroupDocument(mockReq, mockRes)).rejects.toThrow(
        "File dokumen wajib diunggah."
      );
      expect(mockGroupDocumentService.createGroupDocument).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar error jika judul kosong atau hanya spasi", async () => {
      // Arrange
      mockReq.file = { originalname: "file.pdf", size: 100, buffer: Buffer.from("abc") };
      mockReq.body = { title: "   " };

      // Act & Assert
      await expect(controller.uploadGroupDocument(mockReq, mockRes)).rejects.toThrow(
        "Judul dokumen wajib diisi."
      );
      expect(mockGroupDocumentService.createGroupDocument).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar error jika judul melebihi 200 karakter", async () => {
      // Arrange
      mockReq.file = { originalname: "file.pdf", size: 100, buffer: Buffer.from("abc") };
      mockReq.body = { title: "A".repeat(201) };

      // Act & Assert
      await expect(controller.uploadGroupDocument(mockReq, mockRes)).rejects.toThrow(
        "Judul dokumen maksimal 200 karakter."
      );
    });

    it("Negative Path: melempar error jika signerUserIds bukan array", async () => {
      // Arrange
      mockReq.file = { originalname: "file.pdf", size: 100, buffer: Buffer.from("abc") };
      mockReq.body = { title: "Valid Title", signerUserIds: '{"invalid": "object"}' };

      // Act & Assert
      await expect(controller.uploadGroupDocument(mockReq, mockRes)).rejects.toThrow(
        "signerUserIds harus berupa array."
      );
    });
  });

  describe("getPresignedUrl", () => {
    it("Happy Path: berhasil mengembalikan presigned URL untuk direct upload (200 OK)", async () => {
      // Arrange
      mockReq.body = { fileName: "contract.pdf", contentType: "application/pdf" };
      const expectedResult = { uploadUrl: "https://b2.com/upload", filePath: "groups/10/contract.pdf" };
      mockGroupDocumentService.getGroupDocumentPresignedUrl.mockResolvedValue(expectedResult);

      // Act
      await controller.getPresignedUrl(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Presigned upload URL berhasil dibuat.",
          data: expectedResult,
        })
      );
      expect(mockGroupDocumentService.getGroupDocumentPresignedUrl).toHaveBeenCalledWith(
        mockUserId,
        validGroupId,
        "contract.pdf",
        "application/pdf"
      );
    });

    it("Negative Path: melempar error jika fileName kosong", async () => {
      // Arrange
      mockReq.body = { fileName: "" };

      // Act & Assert
      await expect(controller.getPresignedUrl(mockReq, mockRes)).rejects.toThrow(
        "Nama file ('fileName') wajib diisi."
      );
    });
  });

  describe("confirmDirectUpload", () => {
    it("Happy Path: berhasil mengonfirmasi direct upload dokumen grup (201 Created)", async () => {
      // Arrange
      mockReq.body = {
        filePath: "groups/10/file.pdf",
        title: "Perjanjian Kerjasama",
        signerUserIds: ["signer-1"],
        hash: validSha256,
      };
      const createdDoc = { id: validDocumentId, title: "Perjanjian Kerjasama" };
      mockGroupDocumentService.confirmGroupDocumentDirectUpload.mockResolvedValue(createdDoc);

      // Act
      await controller.confirmDirectUpload(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen grup berhasil diverifikasi dan disimpan.",
          data: createdDoc,
        })
      );
      expect(mockGroupDocumentService.confirmGroupDocumentDirectUpload).toHaveBeenCalledWith(
        mockUserId,
        validGroupId,
        {
          filePath: "groups/10/file.pdf",
          title: "Perjanjian Kerjasama",
          signerUserIds: ["signer-1"],
          hash: validSha256,
        }
      );
    });

    it("Negative Path: melempar error jika hash bukan SHA-256 hex 64 karakter", async () => {
      mockReq.body = {
        filePath: "groups/10/file.pdf",
        title: "Judul Valid",
        hash: "short-hash",
      };

      await expect(controller.confirmDirectUpload(mockReq, mockRes)).rejects.toThrow(
        "Field 'hash' wajib diisi (SHA-256 checksum, 64 karakter hex)."
      );
    });

    it("Negative Path: melempar error jika judul kosong saat konfirmasi", async () => {
      // Arrange
      mockReq.body = { title: "", filePath: "groups/10/file.pdf", hash: validSha256 };

      // Act & Assert
      await expect(controller.confirmDirectUpload(mockReq, mockRes)).rejects.toThrow(
        "Judul dokumen wajib diisi."
      );
    });

    it("Negative Path: melempar error jika judul melebihi 200 karakter", async () => {
      // Arrange
      mockReq.body = { title: "X".repeat(201), filePath: "groups/10/file.pdf", hash: validSha256 };

      // Act & Assert
      await expect(controller.confirmDirectUpload(mockReq, mockRes)).rejects.toThrow(
        "Judul dokumen maksimal 200 karakter."
      );
    });
  });

  describe("assignDocumentToGroup", () => {
    it("Happy Path: berhasil memasukkan dokumen pribadi ke grup (200 OK)", async () => {
      // Arrange
      mockReq.body = { documentId: validDocumentId, signerUserIds: ["signer-1"] };
      const updatedDoc = { id: validDocumentId, groupId: validGroupId };
      mockGroupDocumentService.assignDocumentToGroup.mockResolvedValue(updatedDoc);

      // Act
      await controller.assignDocumentToGroup(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen berhasil dimasukkan ke grup.",
          data: updatedDoc,
        })
      );
      expect(mockGroupDocumentService.assignDocumentToGroup).toHaveBeenCalledWith(
        validDocumentId,
        validGroupId,
        mockUserId,
        ["signer-1"]
      );
    });
  });

  describe("unassignDocumentFromGroup", () => {
    it("Happy Path: berhasil melepaskan dokumen dari grup (200 OK)", async () => {
      // Arrange
      mockReq.params.documentId = validDocumentId;
      mockGroupDocumentService.unassignDocumentFromGroup.mockResolvedValue();

      // Act
      await controller.unassignDocumentFromGroup(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen berhasil dilepaskan dari grup.",
        })
      );
      expect(mockGroupDocumentService.unassignDocumentFromGroup).toHaveBeenCalledWith(
        validGroupId,
        validDocumentId,
        mockUserId
      );
    });
  });

  describe("updateDocumentSigners", () => {
    it("Happy Path: berhasil memperbarui daftar penanda tangan grup (200 OK)", async () => {
      // Arrange
      mockReq.params.documentId = validDocumentId;
      mockReq.body = { signerUserIds: ["signer-a", "signer-b"] };
      const updatedDoc = { id: validDocumentId, status: "pending" };
      mockGroupDocumentService.updateGroupDocumentSigners.mockResolvedValue(updatedDoc);

      // Act
      await controller.updateDocumentSigners(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Daftar penanda tangan diperbarui.",
          data: updatedDoc,
        })
      );
      expect(mockGroupDocumentService.updateGroupDocumentSigners).toHaveBeenCalledWith(
        validGroupId,
        validDocumentId,
        mockUserId,
        ["signer-a", "signer-b"]
      );
    });

    it("Negative Path: melempar error jika signerUserIds bukan array", async () => {
      // Arrange
      mockReq.params.documentId = validDocumentId;
      mockReq.body = { signerUserIds: '{"invalid": true}' };

      // Act & Assert
      await expect(controller.updateDocumentSigners(mockReq, mockRes)).rejects.toThrow(
        "signerUserIds harus berupa array."
      );
    });
  });

  describe("deleteGroupDocument", () => {
    it("Happy Path: berhasil menghapus dokumen grup secara permanen (200 OK)", async () => {
      // Arrange
      mockReq.params.documentId = validDocumentId;
      mockGroupDocumentService.deleteGroupDocument.mockResolvedValue({ message: "Dokumen berhasil dihapus." });

      // Act
      await controller.deleteGroupDocument(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen grup berhasil dihapus.",
        })
      );
      expect(mockGroupDocumentService.deleteGroupDocument).toHaveBeenCalledWith(
        validDocumentId,
        mockUserId,
        validGroupId
      );
    });
  });

  describe("getGroupDocumentDetail", () => {
    it("Happy Path: berhasil mengambil detail dokumen grup dan menormalisasi avatar penanda tangan", async () => {
      // Arrange
      mockReq.params.documentId = validDocumentId;
      mockReq.query.includeSignatureImages = "true";

      const docDetail = {
        id: validDocumentId,
        title: "Dokumen Detail",
        signerRequests: [
          {
            id: 1,
            user: {
              name: "Budi",
              profilePictureUrl: "avatars/budi.jpg",
            },
          },
        ],
      };
      mockGroupDocumentService.getGroupDocumentDetail.mockResolvedValue(docDetail);

      // Act
      await controller.getGroupDocumentDetail(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Detail dokumen grup berhasil diambil.",
          data: expect.objectContaining({
            id: validDocumentId,
            signerRequests: expect.arrayContaining([
              expect.objectContaining({
                user: expect.objectContaining({
                  profilePictureUrl: expect.any(String),
                }),
              }),
            ]),
          }),
        })
      );
      expect(mockGroupDocumentService.getGroupDocumentDetail).toHaveBeenCalledWith(
        validGroupId,
        validDocumentId,
        mockUserId,
        { includeSignatureImages: true }
      );
    });
  });

  describe("finalizeDocument", () => {
    it("Happy Path: menangani mode job asinkron dengan status 202 Accepted", async () => {
      // Arrange
      mockReq.params.documentId = validDocumentId;
      mockReq.body = { auditTrailMode: "separate" };
      mockReq.get = jest.fn((header) =>
        header === "Idempotency-Key" ? "idem-key-123" : null
      );

      const jobResult = {
        mode: "job",
        jobId: "job-abc",
        status: "processing",
        reused: false,
      };
      mockGroupDocumentService.finalizeGroupDocument.mockResolvedValue(jobResult);

      // Act
      await controller.finalizeDocument(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(202);
      expect(mockRes.json).toHaveBeenCalledWith({
        status: "success",
        message: "Permintaan finalisasi dokumen grup diterima dan sedang diproses.",
        data: {
          jobId: "job-abc",
          status: "processing",
          reused: false,
          mode: "job",
        },
      });
      expect(mockGroupDocumentService.finalizeGroupDocument).toHaveBeenCalledWith(
        validGroupId,
        validDocumentId,
        mockUserId,
        {
          auditTrailMode: "separate",
          idempotencyKey: "idem-key-123",
        }
      );
    });

    it("Happy Path: menangani mode sinkron dengan status 200 OK", async () => {
      // Arrange
      mockReq.params.documentId = validDocumentId;
      const syncResult = {
        url: "https://b2.com/final.pdf",
        accessCode: "AC1234",
        alreadyFinalized: false,
        document: { id: validDocumentId },
      };
      mockGroupDocumentService.finalizeGroupDocument.mockResolvedValue(syncResult);

      // Act
      await controller.finalizeDocument(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen berhasil difinalisasi.",
          data: syncResult,
        })
      );
    });
  });

  describe("getDeletedGroupDocuments (Trash)", () => {
    it("Happy Path: berhasil mengambil daftar dokumen terhapus dengan paginasi (200 OK)", async () => {
      // Arrange
      mockReq.query = { page: "2", limit: "15" };
      const trashData = {
        documents: [{ id: validDocumentId, title: "Trash Doc" }],
        meta: { total: 1, page: 2, limit: 15, totalPages: 1 },
      };
      mockGroupDocumentService.getDeletedGroupDocuments.mockResolvedValue(trashData);

      // Act
      await controller.getDeletedGroupDocuments(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen terhapus grup berhasil diambil.",
          data: trashData,
        })
      );
      expect(mockGroupDocumentService.getDeletedGroupDocuments).toHaveBeenCalledWith(
        validGroupId,
        mockUserId,
        { page: 2, limit: 15 }
      );
    });
  });

  describe("restoreGroupDocument", () => {
    it("Happy Path: berhasil me-restore dokumen dari trash (200 OK)", async () => {
      // Arrange
      mockReq.params.documentId = validDocumentId;
      const restoredDoc = { id: validDocumentId, deletedAt: null };
      mockGroupDocumentService.restoreGroupDocument.mockResolvedValue(restoredDoc);

      // Act
      await controller.restoreGroupDocument(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Dokumen grup berhasil di-restore.",
          data: restoredDoc,
        })
      );
      expect(mockGroupDocumentService.restoreGroupDocument).toHaveBeenCalledWith(
        validGroupId,
        validDocumentId,
        mockUserId
      );
    });
  });
});
