import { jest } from "@jest/globals";
import { DocumentSignatureUseCases } from "../../../../src/application/documents/DocumentSignatureUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import SignatureError from "../../../../src/errors/SignatureError.js";
import { DOCUMENT_LIMITS } from "../../../../src/config/constants.js";

describe("DocumentSignatureUseCases (Personal Signing)", () => {
  let useCases;
  let mockSignatureRepo;
  let mockDocumentRepo;
  let mockVersionRepo;
  let mockPdfService;
  let mockAuditService;
  let mockUserService;
  let mockFileStorage;
  let mockHasher;

  const validSignatureImageUrl =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  const sampleAuditData = {
    ipAddress: "192.168.1.100",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
  };

  const sampleSignatures = [
    {
      signatureImageUrl: validSignatureImageUrl,
      pageNumber: 1,
      positionX: 100,
      positionY: 200,
      width: 120,
      height: 60,
      method: "canvas",
    },
  ];

  beforeEach(() => {
    // -------------------------------------------------------------
    // Arrange: Siapkan mock untuk seluruh dependensi eksternal
    // -------------------------------------------------------------
    mockUserService = {
      findById: jest.fn().mockResolvedValue({
        id: "user-123",
        name: "Budi Santoso",
        email: "budi@perusahaan.co.id",
      }),
    };

    mockDocumentRepo = {
      update: jest.fn().mockResolvedValue({ id: "doc-001", status: "completed" }),
      withTransaction: jest.fn(async (callback) => callback("mock-tx")),
    };

    mockVersionRepo = {
      findById: jest.fn().mockResolvedValue({
        id: "ver-001",
        documentId: "doc-001",
        document: {
          id: "doc-001",
          userId: "user-123",
          status: "pending",
          title: "Surat Kontrak Kerja",
        },
      }),
      countByDocumentId: jest.fn().mockResolvedValue(1),
      create: jest.fn().mockResolvedValue({
        id: "ver-002",
        documentId: "doc-001",
        url: "https://storage.example.com/signed-doc.pdf",
      }),
      findMetadataById: jest.fn().mockResolvedValue({
        id: "ver-001",
        url: "https://storage.example.com/doc-v1.pdf",
        auditTrailUrl: "https://storage.example.com/audit-v1.pdf",
      }),
    };

    mockSignatureRepo = {
      createMany: jest.fn().mockImplementation((rows) =>
        Promise.resolve(
          rows.map((r, i) => ({
            id: `sig-${i + 1}`,
            ...r,
          }))
        )
      ),
      update: jest.fn().mockResolvedValue({}),
      deleteManyByIds: jest.fn().mockResolvedValue({ count: 1 }),
      findFinalAccessCodeByDocumentId: jest.fn().mockResolvedValue("AC-9999"),
    };

    mockPdfService = {
      generateSignedPdf: jest.fn().mockResolvedValue({
        signedFileBuffer: Buffer.from("%PDF-1.4 Mock Signed PDF"),
        publicUrl: "https://storage.example.com/signed-doc.pdf",
        accessCode: "ACC-123456",
        auditTrailBuffer: Buffer.from("%PDF-1.4 Mock Audit Trail PDF"),
      }),
    };

    mockAuditService = {
      log: jest.fn().mockResolvedValue(undefined),
    };

    mockFileStorage = {
      uploadFile: jest.fn().mockResolvedValue("audit-trails/user-123/mock-audit.pdf"),
    };

    mockHasher = {
      sha256Hex: jest.fn().mockReturnValue("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    };

    useCases = new DocumentSignatureUseCases({
      signatureRepository: mockSignatureRepo,
      documentRepository: mockDocumentRepo,
      versionRepository: mockVersionRepo,
      pdfService: mockPdfService,
      auditService: mockAuditService,
      userService: mockUserService,
      fileStorage: mockFileStorage,
      hasher: mockHasher,
      signingJobService: null,
    });
  });

  // =================================================================
  // 1. HAPPY PATH SCENARIOS
  // =================================================================
  describe("Happy Path Scenarios", () => {
    it("berhasil menandatangani dokumen personal secara sinkron dan menegakkan teks consent server-side", async () => {
      // Arrange
      const userId = "user-123";
      const documentVersionId = "ver-001";
      const options = { displayQrCode: true, auditTrailMode: "embedded" };

      // Act
      const result = await useCases.addPersonalSignature(
        userId,
        documentVersionId,
        sampleSignatures,
        sampleAuditData,
        options
      );

      // Assert: Output kontrak fungsi
      expect(result).toBeDefined();
      expect(result.versionId).toBe("ver-002");
      expect(result.url).toBe("https://storage.example.com/signed-doc.pdf");
      expect(result.accessCode).toBe("ACC-123456");
      expect(result.mode).toBe("sync");

      // Assert: Bukti hukum dan consent klausul UU ITE
      expect(mockSignatureRepo.createMany).toHaveBeenCalledTimes(1);
      const insertedRows = mockSignatureRepo.createMany.mock.calls[0][0];
      expect(insertedRows[0].consentText).toBe(
        "Saya menyetujui dokumen ini secara elektronik dan mengikat secara hukum."
      );
      expect(insertedRows[0].consentTimestamp).toBeInstanceOf(Date);
      expect(insertedRows[0].ipAddress).toBe(sampleAuditData.ipAddress);

      // Assert: Status dokumen berubah menjadi completed dalam transaksi
      expect(mockDocumentRepo.withTransaction).toHaveBeenCalledTimes(1);
      expect(mockDocumentRepo.update).toHaveBeenCalledWith(
        "doc-001",
        {
          currentVersionId: "ver-002",
          status: "completed",
          signedFileUrl: "https://storage.example.com/signed-doc.pdf",
        },
        { transaction: "mock-tx" }
      );

      // Assert: Audit log tercatat
      expect(mockAuditService.log).toHaveBeenCalledWith(
        "SIGN_DOCUMENT_PERSONAL",
        userId,
        "doc-001",
        "Membubuhkan tanda tangan mandiri.",
        null
      );
    });

    it("menangani multiple signatures (misal paraf dan tanda tangan) dalam satu kali request", async () => {
      // Arrange
      const multiSignatures = [
        {
          signatureImageUrl: validSignatureImageUrl,
          pageNumber: 1,
          positionX: 50,
          positionY: 100,
          width: 80,
          height: 40,
        },
        {
          signatureImageUrl: validSignatureImageUrl,
          pageNumber: 2,
          positionX: 300,
          positionY: 500,
          width: 140,
          height: 70,
        },
      ];

      // Act
      const result = await useCases.addPersonalSignature(
        "user-123",
        "ver-001",
        multiSignatures,
        sampleAuditData,
        { displayQrCode: false }
      );

      // Assert
      expect(result.versionId).toBe("ver-002");
      expect(mockSignatureRepo.createMany).toHaveBeenCalledTimes(1);
      const insertedRows = mockSignatureRepo.createMany.mock.calls[0][0];
      expect(insertedRows).toHaveLength(2);
      expect(insertedRows[0].pageNumber).toBe(1);
      expect(insertedRows[1].pageNumber).toBe(2);
    });
  });

  // =================================================================
  // 2. NEGATIVE PATH & ERROR HANDLING
  // =================================================================
  describe("Negative Path & Error Handling", () => {
    it("melempar CommonError.NotFound jika user tidak terdaftar", async () => {
      // Arrange
      mockUserService.findById.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.addPersonalSignature(
          "user-ghost",
          "ver-001",
          sampleSignatures,
          sampleAuditData,
          {}
        )
      ).rejects.toThrow(CommonError);
    });

    it("melempar SignatureError.NotFound jika versi dokumen tidak ditemukan", async () => {
      // Arrange
      mockVersionRepo.findById.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.addPersonalSignature(
          "user-123",
          "ver-nonexistent",
          sampleSignatures,
          sampleAuditData,
          {}
        )
      ).rejects.toThrow(SignatureError);
    });

    it("melempar SignatureError.Unauthorized jika user mencoba menandatangani dokumen milik orang lain (IDOR Prevention)", async () => {
      // Arrange: Dokumen dimiliki oleh user-999, tetapi yang memanggil user-123
      mockVersionRepo.findById.mockResolvedValue({
        id: "ver-001",
        documentId: "doc-001",
        document: {
          id: "doc-001",
          userId: "user-999", // Pemilik lain
          status: "pending",
        },
      });

      // Act & Assert
      await expect(
        useCases.addPersonalSignature(
          "user-123",
          "ver-001",
          sampleSignatures,
          sampleAuditData,
          {}
        )
      ).rejects.toThrow(SignatureError);

      expect(mockPdfService.generateSignedPdf).not.toHaveBeenCalled();
    });

    it("melempar CommonError.BadRequest jika batas revisi versi dokumen telah tercapai", async () => {
      // Arrange: Batas revisi terpenuhi
      mockVersionRepo.countByDocumentId.mockResolvedValue(DOCUMENT_LIMITS.MAX_VERSION_LIMIT);

      // Act & Assert
      await expect(
        useCases.addPersonalSignature(
          "user-123",
          "ver-001",
          sampleSignatures,
          sampleAuditData,
          {}
        )
      ).rejects.toThrow(CommonError);

      expect(mockSignatureRepo.createMany).not.toHaveBeenCalled();
    });

    it("melempar error jika signatureImageUrl tidak valid (misal skema javascript: atau kosong)", async () => {
      // Arrange
      const maliciousSignatures = [
        {
          signatureImageUrl: "javascript:alert('xss')",
          pageNumber: 1,
          positionX: 0,
          positionY: 0,
        },
      ];

      // Act & Assert
      await expect(
        useCases.addPersonalSignature(
          "user-123",
          "ver-001",
          maliciousSignatures,
          sampleAuditData,
          {}
        )
      ).rejects.toThrow();

      expect(mockSignatureRepo.createMany).not.toHaveBeenCalled();
    });

    it("melakukan rollback baris tanda tangan di DB jika proses rendering PDF melempar error", async () => {
      // Arrange: Simulasikan crash di mesin PDF
      const pdfError = new Error("Mesin PDF kehabisan memori");
      mockPdfService.generateSignedPdf.mockRejectedValue(pdfError);

      // Act & Assert
      await expect(
        useCases.addPersonalSignature(
          "user-123",
          "ver-001",
          sampleSignatures,
          sampleAuditData,
          {}
        )
      ).rejects.toThrow("Mesin PDF kehabisan memori");

      // Assert: Rollback membersihkan id signature yang sempat dibuat
      expect(mockSignatureRepo.deleteManyByIds).toHaveBeenCalledWith(["sig-1"]);
      expect(mockDocumentRepo.update).not.toHaveBeenCalled();
    });

    it("Security (K-01): menolak penandatanganan dokumen grup atau PackageItem lewat endpoint personal", async () => {
      mockVersionRepo.findById.mockResolvedValueOnce({
        id: "ver-001",
        documentId: "doc-group-1",
        document: {
          id: "doc-group-1",
          userId: "user-123",
          groupId: 10,
          status: "pending",
        },
      });

      await expect(
        useCases.addPersonalSignature("user-123", "ver-001", sampleSignatures, sampleAuditData, {})
      ).rejects.toThrow("Dokumen grup hanya dapat ditandatangani melalui alur tanda tangan grup.");

      mockVersionRepo.findById.mockResolvedValueOnce({
        id: "ver-002",
        documentId: "doc-pkg-1",
        document: {
          id: "doc-pkg-1",
          userId: "user-123",
          groupId: null,
          type: "PackageItem",
          status: "pending",
        },
      });

      await expect(
        useCases.addPersonalSignature("user-123", "ver-002", sampleSignatures, sampleAuditData, {})
      ).rejects.toThrow("Dokumen paket hanya dapat ditandatangani melalui alur tanda tangan paket.");
    });

    it("Security (H-01): menolak penandatanganan jika documentVersionId bukan currentVersionId aktif", async () => {
      mockVersionRepo.findById.mockResolvedValueOnce({
        id: "ver-old-001",
        documentId: "doc-001",
        document: {
          id: "doc-001",
          userId: "user-123",
          status: "pending",
          currentVersionId: "ver-current-002",
        },
      });

      await expect(
        useCases.addPersonalSignature("user-123", "ver-old-001", sampleSignatures, sampleAuditData, {})
      ).rejects.toThrow("Versi dokumen ini bukan versi aktif.");
    });
  });

  // =================================================================
  // 3. BOUNDARY & IDEMPOTENCY CASES
  // =================================================================
  describe("Boundary & Idempotency Cases", () => {
    it("mengembalikan respons alreadySigned jika dokumen sudah berstatus 'completed' (Idempotent Retry)", async () => {
      // Arrange: Dokumen sudah selesai ditandatangani sebelumnya
      mockVersionRepo.findById.mockResolvedValue({
        id: "ver-001",
        documentId: "doc-001",
        document: {
          id: "doc-001",
          userId: "user-123",
          status: "completed",
          currentVersionId: "ver-final",
          signedFileUrl: "https://storage.example.com/already-completed.pdf",
        },
      });

      // Act
      const result = await useCases.addPersonalSignature(
        "user-123",
        "ver-001",
        sampleSignatures,
        sampleAuditData,
        {}
      );

      // Assert
      expect(result).toBeDefined();
      expect(result.alreadySigned).toBe(true);
      expect(result.url).toBe("https://storage.example.com/already-completed.pdf");
      expect(result.accessCode).toBe("AC-9999");

      // Assert: Mesin PDF dan createMany TIDAK dipanggil ulang
      expect(mockPdfService.generateSignedPdf).not.toHaveBeenCalled();
      expect(mockSignatureRepo.createMany).not.toHaveBeenCalled();
    });
  });
});
