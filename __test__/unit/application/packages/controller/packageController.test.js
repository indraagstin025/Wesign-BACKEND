import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { createPackageController } from "../../../../../src/controllers/packageController.js";

// Mock idempotency
jest.mock("../../../../../src/lib/idempotency.js", () => ({
  getIdempotencyKey: jest.fn(() => "mock-key-123"),
  hashBuffer: jest.fn(() => "mock-hash"),
  hashIdempotencyPayload: jest.fn(() => "mock-fingerprint"),
  runIdempotentRequest: jest.fn(async ({ handler }) => ({
    data: await handler(),
    replayed: false,
  })),
  withReplayMarker: jest.fn((data) => data),
}));

// Mock requestHelper
jest.mock("../../../../../src/utils/requestHelper.js", () => ({
  getRealIpAddress: jest.fn(() => "127.0.0.1"),
}));

describe("packageController Unit Tests", () => {
  let mockPackageService;
  let controller;
  let mockReq;
  let mockRes;

  const mockUserId = "user-123";
  const mockPackageId = "pkg-456";

  beforeEach(() => {
    jest.clearAllMocks();

    mockPackageService = {
      createPackage: jest.fn(),
      createPackageMultiUpload: jest.fn(),
      getBatchPresignedUrls: jest.fn(),
      confirmPackageDirectUpload: jest.fn(),
      getPackageDetails: jest.fn(),
      getAllPackages: jest.fn(),
      signPackage: jest.fn(),
      updatePackage: jest.fn(),
      deletePackage: jest.fn(),
      getMyDeletedPackages: jest.fn(),
      restoreMyPackage: jest.fn(),
      hardDeletePackage: jest.fn(),
    };

    controller = createPackageController(mockPackageService);

    mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };

    mockReq = {
      user: { id: mockUserId },
      params: {},
      query: {},
      body: {},
      files: [],
      headers: {},
      get: jest.fn().mockReturnValue(null),
    };
  });

  describe("Constructor", () => {
    it("melempar Error jika packageService tidak disediakan", () => {
      expect(() => createPackageController(null)).toThrow(
        "createPackageController: 'packageService' tidak disediakan."
      );
    });
  });

  describe("createPackage", () => {
    it("Happy Path: berhasil membuat paket baru (201 Created)", async () => {
      mockReq.body = { documentIds: ["doc-1", "doc-2"], title: "Kontrak", label: "Legal" };
      const expectedPkg = { id: mockPackageId, title: "Kontrak" };
      mockPackageService.createPackage.mockResolvedValue(expectedPkg);

      await controller.createPackage(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Paket berhasil dibuat.",
          data: expectedPkg,
        })
      );
      expect(mockPackageService.createPackage).toHaveBeenCalledWith(
        mockUserId,
        "Kontrak",
        ["doc-1", "doc-2"],
        "Legal"
      );
    });

    it("Negative Path: melempar error jika documentIds bukan array atau kosong", async () => {
      mockReq.body = { documentIds: [] };

      await expect(controller.createPackage(mockReq, mockRes)).rejects.toThrow(
        "Array 'documentIds' (berisi ID dokumen) wajib diisi."
      );
    });
  });

  describe("uploadPackage", () => {
    it("Happy Path: berhasil mengunggah file multi-upload untuk paket baru (201 Created)", async () => {
      mockReq.files = [
        { originalname: "doc1.pdf", size: 100, mimetype: "application/pdf", buffer: Buffer.from("a") },
      ];
      mockReq.body = { title: "Bulk Pkg", label: "General" };

      const uploadResult = {
        status: "success",
        summary: { total: 1, success: 1, failed: 0 },
        package: { id: mockPackageId },
      };
      mockPackageService.createPackageMultiUpload.mockResolvedValue(uploadResult);

      await controller.uploadPackage(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: uploadResult,
        })
      );
    });

    it("Partial Success: mengembalikan status 207 Multi-Status jika ada file yang gagal validasi", async () => {
      mockReq.files = [
        { originalname: "valid.pdf", size: 100, buffer: Buffer.from("a") },
      ];
      const partialResult = {
        status: "partial_success",
        summary: { total: 2, success: 1, failed: 1 },
      };
      mockPackageService.createPackageMultiUpload.mockResolvedValue(partialResult);

      await controller.uploadPackage(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(207);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "partial_success",
          data: partialResult,
        })
      );
    });

    it("Negative Path: melempar error jika files kosong", async () => {
      mockReq.files = [];
      await expect(controller.uploadPackage(mockReq, mockRes)).rejects.toThrow(
        "Tidak ada file yang diunggah."
      );
    });
  });

  describe("getBatchPresignedUrls", () => {
    it("Happy Path: berhasil mendapatkan batch presigned URLs (200 OK)", async () => {
      mockReq.body = { files: [{ fileName: "test.pdf" }] };
      const expectedData = { items: [{ fileName: "test.pdf", uploadUrl: "https://b2.com/put" }] };
      mockPackageService.getBatchPresignedUrls.mockResolvedValue(expectedData);

      await controller.getBatchPresignedUrls(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Batch presigned upload URLs berhasil dibuat.",
          data: expectedData,
        })
      );
    });

    it("Negative Path: melempar error jika files bukan array", async () => {
      mockReq.body = { files: null };
      await expect(controller.getBatchPresignedUrls(mockReq, mockRes)).rejects.toThrow(
        "Array 'files' berisi nama dokumen wajib disediakan."
      );
    });
  });

  describe("confirmPackageUpload", () => {
    it("Happy Path: berhasil mengonfirmasi direct upload paket (201 Created)", async () => {
      mockReq.body = {
        title: "Pkg Direct",
        documents: [{ fileName: "doc.pdf", filePath: "documents/123/doc.pdf" }],
      };
      const result = {
        status: "success",
        summary: { total: 1, success: 1, failed: 0 },
      };
      mockPackageService.confirmPackageDirectUpload.mockResolvedValue(result);

      await controller.confirmPackageUpload(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: result,
        })
      );
    });

    it("Partial Success: mengembalikan status 207 jika ada dokumen yang gagal verifikasi cloud", async () => {
      mockReq.body = {
        documents: [{ fileName: "doc.pdf", filePath: "documents/123/doc.pdf" }],
      };
      const result = {
        status: "partial_success",
        summary: { total: 2, success: 1, failed: 1 },
      };
      mockPackageService.confirmPackageDirectUpload.mockResolvedValue(result);

      await controller.confirmPackageUpload(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(207);
    });

    it("Negative Path: melempar error jika documents kosong", async () => {
      mockReq.body = { documents: [] };
      await expect(controller.confirmPackageUpload(mockReq, mockRes)).rejects.toThrow(
        "Array 'documents' berisi dokumen yang terunggah wajib disediakan."
      );
    });
  });

  describe("getPackageDetails", () => {
    it("Happy Path: berhasil mengambil detail paket (200 OK)", async () => {
      mockReq.params = { packageId: mockPackageId };
      const pkg = { id: mockPackageId, title: "Kontrak" };
      mockPackageService.getPackageDetails.mockResolvedValue(pkg);

      await controller.getPackageDetails(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: pkg,
        })
      );
      expect(mockPackageService.getPackageDetails).toHaveBeenCalledWith(mockPackageId, mockUserId);
    });
  });

  describe("getAllPackages", () => {
    it("Happy Path: berhasil mengambil daftar paket dengan paginasi (200 OK)", async () => {
      mockReq.query = { page: "2", limit: "10", status: "pending", search: "Perjanjian" };
      const resultData = { data: [{ id: "pkg-1" }], meta: { total: 1 } };
      mockPackageService.getAllPackages.mockResolvedValue(resultData);

      await controller.getAllPackages(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockPackageService.getAllPackages).toHaveBeenCalledWith(mockUserId, {
        page: 2,
        limit: 10,
        status: "pending",
        search: "Perjanjian",
      });
    });
  });

  describe("signPackage", () => {
    it("Happy Path: berhasil menandatangani paket via sync mode (200 OK)", async () => {
      mockReq.params = { packageId: mockPackageId };
      mockReq.body = { signatures: [{ packageDocId: "pdoc-1" }], auditTrailMode: "embedded" };
      const signResult = { packageId: mockPackageId, status: "completed", mode: "sync" };
      mockPackageService.signPackage.mockResolvedValue(signResult);

      await controller.signPackage(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Paket berhasil ditandatangani.",
          data: signResult,
        })
      );
    });

    it("Job Mode: mengembalikan 202 Accepted jika proses dialihkan ke background BullMQ worker", async () => {
      mockReq.params = { packageId: mockPackageId };
      mockReq.body = { signatures: [{ packageDocId: "pdoc-1" }] };
      const jobResult = { jobId: "job-100", status: "queued", reused: false, mode: "job" };
      mockPackageService.signPackage.mockResolvedValue(jobResult);

      await controller.signPackage(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(202);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "success",
          message: "Permintaan tanda tangan paket diterima dan sedang diproses.",
          data: expect.objectContaining({ jobId: "job-100", mode: "job" }),
        })
      );
    });

    it("Negative Path: melempar error jika signatures bukan array atau kosong", async () => {
      mockReq.params = { packageId: mockPackageId };
      mockReq.body = { signatures: [] };

      await expect(controller.signPackage(mockReq, mockRes)).rejects.toThrow(
        "Array 'signatures' (berisi data TTD) wajib diisi."
      );
    });
  });

  describe("updatePackage & deletePackage", () => {
    it("updatePackage: berhasil memperbarui data paket (200 OK)", async () => {
      mockReq.params = { packageId: mockPackageId };
      mockReq.body = { title: "Updated Title", label: "Finance" };
      const updated = { id: mockPackageId, title: "Updated Title" };
      mockPackageService.updatePackage.mockResolvedValue(updated);

      await controller.updatePackage(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockPackageService.updatePackage).toHaveBeenCalledWith(mockPackageId, mockUserId, {
        title: "Updated Title",
        label: "Finance",
      });
    });

    it("deletePackage: berhasil menghapus paket (200 OK)", async () => {
      mockReq.params = { packageId: mockPackageId };
      mockPackageService.deletePackage.mockResolvedValue(true);

      await controller.deletePackage(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockPackageService.deletePackage).toHaveBeenCalledWith(mockPackageId, mockUserId);
    });
  });

  describe("Trash endpoints", () => {
    it("getMyTrash: berhasil mengambil daftar paket di trash (200 OK)", async () => {
      mockReq.query = { page: "1", limit: "5" };
      mockPackageService.getMyDeletedPackages.mockResolvedValue({ data: [] });

      await controller.getMyTrash(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockPackageService.getMyDeletedPackages).toHaveBeenCalledWith(mockUserId, {
        page: 1,
        limit: 5,
      });
    });

    it("restoreMyPackage: berhasil me-restore paket (200 OK)", async () => {
      mockReq.params = { packageId: mockPackageId };
      mockPackageService.restoreMyPackage.mockResolvedValue({ id: mockPackageId });

      await controller.restoreMyPackage(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockPackageService.restoreMyPackage).toHaveBeenCalledWith(mockPackageId, mockUserId);
    });

    it("hardDeleteMyPackage: berhasil menghapus permanen paket (200 OK)", async () => {
      mockReq.params = { packageId: mockPackageId };
      mockPackageService.hardDeletePackage.mockResolvedValue(true);

      await controller.hardDeleteMyPackage(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockPackageService.hardDeletePackage).toHaveBeenCalledWith(mockPackageId, mockUserId);
    });
  });
});
