import { jest } from "@jest/globals";
import { DocumentSignatureUseCases } from "../../src/application/documents/DocumentSignatureUseCases.js";
import { DOCUMENT_LIMITS } from "../../src/config/constants.js";

describe("DocumentSignatureUseCases", () => {
  let service;
  let mockSignatureRepository;
  let mockDocumentRepository;
  let mockVersionRepository;
  let mockPdfService;
  let mockAuditService;
  let mockUserService;
  let mockFileStorage;
  let mockHasher;

  beforeEach(() => {
    mockSignatureRepository = {
      createMany: jest.fn(),
      findById: jest.fn(),
      update: jest.fn(),
      deleteManyByIds: jest.fn(),
      findFinalAccessCodeByDocumentId: jest.fn(),
    };

    mockDocumentRepository = {
      update: jest.fn(),
    };

    mockVersionRepository = {
      findById: jest.fn(),
      findMetadataById: jest.fn(),
      create: jest.fn(),
      countByDocumentId: jest.fn(),
    };

    mockPdfService = {
      generateSignedPdf: jest.fn(),
    };

    mockAuditService = {
      log: jest.fn(),
    };

    mockUserService = {
      findById: jest.fn(),
    };

    mockFileStorage = {};

    mockHasher = {
      sha256Hex: jest.fn().mockReturnValue("mocked-sha256-hash"),
    };

    service = new DocumentSignatureUseCases({
      signatureRepository: mockSignatureRepository,
      documentRepository: mockDocumentRepository,
      versionRepository: mockVersionRepository,
      pdfService: mockPdfService,
      auditService: mockAuditService,
      userService: mockUserService,
      fileStorage: mockFileStorage,
      hasher: mockHasher,
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ==========================================================================
  // _assertPersonalVersionLimit
  // ==========================================================================
  describe("_assertPersonalVersionLimit", () => {
    it("Harus throw BadRequest jika jumlah versi mencapai batas MAX_VERSION_LIMIT", async () => {
      const version = { documentId: "doc-1" };
      mockVersionRepository.countByDocumentId.mockResolvedValue(DOCUMENT_LIMITS.MAX_VERSION_LIMIT);

      await expect(service._assertPersonalVersionLimit(version)).rejects.toThrow(
        `Batas revisi dokumen tercapai (${DOCUMENT_LIMITS.MAX_VERSION_LIMIT}).`,
      );
    });

    it("Harus pass jika jumlah versi masih di bawah batas", async () => {
      const version = { documentId: "doc-1" };
      mockVersionRepository.countByDocumentId.mockResolvedValue(5);

      await expect(service._assertPersonalVersionLimit(version)).resolves.toBeUndefined();
    });

    it("Harus throw jika melebihi batas", async () => {
      const version = { documentId: "doc-1" };
      mockVersionRepository.countByDocumentId.mockResolvedValue(DOCUMENT_LIMITS.MAX_VERSION_LIMIT + 1);

      await expect(service._assertPersonalVersionLimit(version)).rejects.toThrow("Batas revisi dokumen tercapai");
    });
  });

  // ==========================================================================
  // addPersonalSignature
  // ==========================================================================
  describe("addPersonalSignature", () => {
    const userId = "user-123";
    const documentVersionId = "version-123";
    const signatures = [
      {
        method: "canvas",
        signatureImageUrl: "data:image/png;base64,xxx",
        positionX: 100,
        positionY: 200,
        pageNumber: 1,
        width: 150,
        height: 50,
      },
    ];
    const auditData = {
      ipAddress: "192.168.1.1",
      userAgent: "Mozilla/5.0",
    };

    beforeEach(() => {
      mockUserService.findById.mockResolvedValue({
        id: userId,
        name: "John Doe",
        email: "john@example.com",
      });

      mockVersionRepository.findById.mockResolvedValue({
        id: documentVersionId,
        documentId: "doc-123",
        url: "http://example.com/original.pdf",
        document: {
          id: "doc-123",
          userId: userId,
          title: "Test Document",
          status: "draft",
        },
      });

      mockVersionRepository.countByDocumentId.mockResolvedValue(1);

      mockSignatureRepository.createMany.mockResolvedValue([
        {
          id: "sig-123",
          userId: userId,
          documentVersionId: documentVersionId,
        },
      ]);

      mockPdfService.generateSignedPdf.mockResolvedValue({
        signedFileBuffer: Buffer.from("signed-pdf"),
        publicUrl: "http://example.com/signed.pdf",
        accessCode: "123456",
        auditTrailBuffer: Buffer.from("audit-trail"),
      });

      mockSignatureRepository.update.mockResolvedValue({});

      mockVersionRepository.create.mockResolvedValue({
        id: "new-version-123",
        documentId: "doc-123",
      });

      mockDocumentRepository.update.mockResolvedValue({
        id: "doc-123",
        status: "completed",
      });
    });

    it("Harus throw NotFound jika user tidak ditemukan", async () => {
      mockUserService.findById.mockResolvedValue(null);

      await expect(
        service.addPersonalSignature(userId, documentVersionId, signatures, auditData, {}),
      ).rejects.toThrow("User tidak ditemukan.");
    });

    it("Harus throw NotFound jika versi tidak ditemukan", async () => {
      mockVersionRepository.findById.mockResolvedValue(null);

      await expect(
        service.addPersonalSignature(userId, documentVersionId, signatures, auditData, {}),
      ).rejects.toThrow("Versi dokumen tidak ditemukan.");
    });

    it("Harus throw Forbidden jika user bukan pemilik dokumen", async () => {
      mockVersionRepository.findById.mockResolvedValue({
        id: documentVersionId,
        documentId: "doc-123",
        document: {
          id: "doc-123",
          userId: "other-user",
          status: "draft",
        },
      });

      await expect(
        service.addPersonalSignature(userId, documentVersionId, signatures, auditData, {}),
      ).rejects.toThrow("Anda tidak memiliki izin untuk menandatangani dokumen ini.");
    });

    it("Harus return alreadySigned response jika dokumen sudah completed", async () => {
      mockVersionRepository.findById.mockResolvedValue({
        id: documentVersionId,
        documentId: "doc-123",
        document: {
          id: "doc-123",
          userId: userId,
          status: "completed",
          currentVersionId: "final-version",
          signedFileUrl: "http://example.com/final.pdf",
        },
      });
      mockVersionRepository.findMetadataById.mockResolvedValue({
        id: "final-version",
        url: "http://example.com/final.pdf",
        auditTrailUrl: "http://example.com/audit.pdf",
      });
      mockSignatureRepository.findFinalAccessCodeByDocumentId.mockResolvedValue("ACC123");

      const result = await service.addPersonalSignature(userId, documentVersionId, signatures, auditData, {});

      expect(result.alreadySigned).toBe(true);
      expect(result.accessCode).toBe("ACC123");
    });

    it("Harus throw BadRequest jika batas revisi tercapai", async () => {
      mockVersionRepository.countByDocumentId.mockResolvedValue(DOCUMENT_LIMITS.MAX_VERSION_LIMIT);

      await expect(
        service.addPersonalSignature(userId, documentVersionId, signatures, auditData, {}),
      ).rejects.toThrow("Batas revisi dokumen tercapai");
    });

    it("Harus berhasil menambahkan signature dengan array", async () => {
      const result = await service.addPersonalSignature(
        userId,
        documentVersionId,
        signatures,
        auditData,
        { displayQrCode: true },
      );

      expect(mockSignatureRepository.createMany).toHaveBeenCalledTimes(1);
      expect(mockPdfService.generateSignedPdf).toHaveBeenCalled();
      expect(mockVersionRepository.create).toHaveBeenCalled();
      expect(mockDocumentRepository.update).toHaveBeenCalledWith("doc-123", expect.objectContaining({ status: "completed" }));
      expect(result).toBeDefined();
      expect(result.mode).toBe("sync");
    });

    it("Harus berhasil menambahkan signature dengan multiple signatures", async () => {
      const multiSignatures = [
        signatures[0],
        { ...signatures[0], pageNumber: 2 },
      ];

      mockSignatureRepository.createMany.mockResolvedValue([
        { id: "sig-1", userId, documentVersionId },
        { id: "sig-2", userId, documentVersionId },
      ]);

      await service.addPersonalSignature(
        userId,
        documentVersionId,
        multiSignatures,
        auditData,
        { displayQrCode: true },
      );

      expect(mockSignatureRepository.createMany).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ pageNumber: 1 }),
          expect.objectContaining({ pageNumber: 2 }),
        ]),
      );
    });

    it("Harus menyimpan accessCode dari pdfService", async () => {
      await service.addPersonalSignature(userId, documentVersionId, signatures, auditData, { displayQrCode: true });

      expect(mockSignatureRepository.update).toHaveBeenCalledWith("sig-123", { accessCode: "123456" });
    });

    it("Harus tidak menyimpan accessCode jika null", async () => {
      mockPdfService.generateSignedPdf.mockResolvedValue({
        signedFileBuffer: Buffer.from("signed-pdf"),
        publicUrl: "http://example.com/signed.pdf",
        accessCode: null,
        auditTrailBuffer: Buffer.from("audit-trail"),
      });

      await service.addPersonalSignature(userId, documentVersionId, signatures, auditData, { displayQrCode: true });

      expect(mockSignatureRepository.update).not.toHaveBeenCalledWith("sig-123", { accessCode: null });
    });

    it("Harus pass displayQrCode ke pdfService", async () => {
      await service.addPersonalSignature(userId, documentVersionId, signatures, auditData, { displayQrCode: false });

      expect(mockPdfService.generateSignedPdf).toHaveBeenCalledWith(
        documentVersionId,
        expect.any(Array),
        expect.objectContaining({ displayQrCode: false }),
      );
    });

    it("Harus log audit jika auditService tersedia", async () => {
      const mockReq = { ip: "127.0.0.1" };

      await service.addPersonalSignature(userId, documentVersionId, signatures, auditData, { displayQrCode: true }, mockReq);

      expect(mockAuditService.log).toHaveBeenCalledWith(
        "SIGN_DOCUMENT_PERSONAL",
        userId,
        "doc-123",
        "Membubuhkan tanda tangan mandiri.",
        mockReq,
      );
    });

    it("Harus tidak error jika auditService tidak tersedia", async () => {
      const serviceWithoutAudit = new DocumentSignatureUseCases({
        signatureRepository: mockSignatureRepository,
        documentRepository: mockDocumentRepository,
        versionRepository: mockVersionRepository,
        pdfService: mockPdfService,
        auditService: null,
        userService: mockUserService,
        fileStorage: mockFileStorage,
        hasher: mockHasher,
      });

      await expect(
        serviceWithoutAudit.addPersonalSignature(userId, documentVersionId, signatures, auditData, { displayQrCode: true }),
      ).resolves.toBeDefined();
    });

    it("Harus cleanup signatures jika PDF generation gagal", async () => {
      mockPdfService.generateSignedPdf.mockRejectedValue(new Error("PDF Error"));
      mockSignatureRepository.deleteManyByIds.mockResolvedValue(undefined);

      await expect(
        service.addPersonalSignature(userId, documentVersionId, signatures, auditData, { displayQrCode: true }),
      ).rejects.toThrow("PDF Error");

      expect(mockSignatureRepository.deleteManyByIds).toHaveBeenCalledWith(["sig-123"]);
    });

    it("Harus gunakan default method canvas jika tidak disediakan", async () => {
      const sigWithoutMethod = [
        {
          signatureImageUrl: "data:image/png;base64,xxx",
          positionX: 100,
          positionY: 200,
          pageNumber: 1,
          width: 150,
          height: 50,
        },
      ];

      await service.addPersonalSignature(userId, documentVersionId, sigWithoutMethod, auditData, { displayQrCode: true });

      expect(mockSignatureRepository.createMany).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ method: "canvas" })]),
      );
    });

    it("Harus return sync mode response dengan url dan versionId", async () => {
      const result = await service.addPersonalSignature(
        userId,
        documentVersionId,
        signatures,
        auditData,
        { displayQrCode: true },
      );

      expect(result.mode).toBe("sync");
      expect(result.versionId).toBe("new-version-123");
      expect(result.url).toBe("http://example.com/signed.pdf");
      expect(result.accessCode).toBe("123456");
    });

    it("Harus throw error signatureImageUrl bukan data URI atau https", async () => {
      const badSignatures = [
        {
          signatureImageUrl: "http://evil.com/xss.svg",
          positionX: 100,
          positionY: 200,
          pageNumber: 1,
          width: 150,
          height: 50,
        },
      ];

      await expect(
        service.addPersonalSignature(userId, documentVersionId, badSignatures, auditData, {}),
      ).rejects.toThrow();
    });
  });

  // ==========================================================================
  // _buildPersonalSignatureRows
  // ==========================================================================
  describe("_buildPersonalSignatureRows", () => {
    it("Harus build rows dengan field yang benar", () => {
      const signatures = [
        {
          signatureImageUrl: "data:image/png;base64,xxx",
          pageNumber: 1,
          positionX: 10,
          positionY: 20,
          width: 100,
          height: 50,
          method: "draw",
          category: "initial",
          metadata: { key: "val" },
        },
      ];
      const auditData = { ipAddress: "10.0.0.1", userAgent: "TestAgent" };

      const rows = service._buildPersonalSignatureRows(signatures, "ver-1", "user-1", auditData);

      expect(rows).toEqual([
        {
          documentVersionId: "ver-1",
          userId: "user-1",
          signatureImageUrl: "data:image/png;base64,xxx",
          pageNumber: 1,
          positionX: 10,
          positionY: 20,
          width: 100,
          height: 50,
          method: "draw",
          category: "initial",
          metadata: { key: "val" },
          ipAddress: "10.0.0.1",
          userAgent: "TestAgent",
        },
      ]);
    });

    it("Harus gunakan default method canvas dan category signing", () => {
      const signatures = [
        {
          signatureImageUrl: "data:image/png;base64,xxx",
          pageNumber: 1,
          positionX: 10,
          positionY: 20,
          width: 100,
          height: 50,
        },
      ];
      const auditData = { ipAddress: "10.0.0.1", userAgent: "TestAgent" };

      const rows = service._buildPersonalSignatureRows(signatures, "ver-1", "user-1", auditData);

      expect(rows[0].method).toBe("canvas");
      expect(rows[0].category).toBe("signing");
      expect(rows[0].metadata).toBeNull();
    });
  });
});
