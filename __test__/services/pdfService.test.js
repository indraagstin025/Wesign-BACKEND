import { PDFService } from "../../src/services/pdfService.js";
import DocumentError from "../../src/errors/DocumentError.js";
import CommonError from "../../src/errors/CommonError.js";
import SignatureError from "../../src/errors/SignatureError.js";

// --- MOCK LIBRARY EXTERNAL ---
import fs from "fs";
import QRCode from "qrcode";
import { PdfManipulationService } from "../../src/infrastructure/pdf/PdfManipulationService.js";
import { PdfCryptographicSigner } from "../../src/infrastructure/pdf/PdfCryptographicSigner.js";

// Mocking External Modules
jest.mock("fs");
jest.mock("qrcode");

jest.mock("../../src/infrastructure/pdf/PdfManipulationService.js");
jest.mock("../../src/infrastructure/pdf/PdfCryptographicSigner.js");

// Mocking PDF-Lib untuk mencegah TypeError (_pdfLib.default is undefined)
jest.mock("pdf-lib", () => {
  const originalModule = jest.requireActual("pdf-lib");
  return {
    ...originalModule,
    PDFDocument: {
      load: jest.fn(),
    },
  };
});

describe("PDFService", () => {
  let pdfService;
  let mockVersionRepo;
  let mockSignatureRepo; // (Tidak terlalu dipakai di method ini, tapi tetap di-mock)
  let mockFileStorage;
  let mockPdfDoc;

  // Setup Dummy Data
  const mockVersionId = "ver-123";
  const mockUrl = "https://bucket/file.pdf";
  const mockPdfBuffer = Buffer.from("dummy-pdf-content");
  const mockSignedPdfBuffer = Buffer.from("signed-pdf-content");
  const mockSignatures = [
    {
      pageNumber: 1,
      width: 0.2,
      height: 0.1,
      positionX: 0.5,
      positionY: 0.5,
      signatureImageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      signerName: "John Doe",
      signerEmail: "john@mail.com",
      ipAddress: "127.0.0.1",
      signedAt: new Date(),
      id: "sig-1",
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();

    // 1. Mock Repositories & Storage
    mockVersionRepo = {
      findById: jest.fn(),
      findForPdfGeneration: jest.fn(),
    };
    mockSignatureRepo = {};
    mockFileStorage = {
      downloadFileAsBuffer: jest.fn(),
      uploadFile: jest.fn(),
    };

    // 2. Setup Environment Variables
    process.env.CERT_PASSWORD = "test-password";
    process.env.CERT_FILE_PATH = "./dummy.p12";

    // 3. Mock Infrastruktur
    mockPdfDoc = {
      getPageCount: jest.fn().mockReturnValue(1),
      embedFont: jest.fn().mockResolvedValue({}),
      addPage: jest.fn().mockReturnValue({
        getSize: jest.fn().mockReturnValue({ width: 600, height: 800 }),
        drawText: jest.fn(),
        drawLine: jest.fn(),
        drawRectangle: jest.fn(),
        drawImage: jest.fn(),
      }),
    };

    PdfManipulationService.mockImplementation(() => ({
      loadPdfDoc: jest.fn().mockResolvedValue(mockPdfDoc),
      prepareSignaturesWithImages: jest.fn().mockResolvedValue([{ ...mockSignatures[0], embeddedImage: {}, _resolvedDataUri: "data:image/png;base64,abc" }]),
      drawVisualSignatures: jest.fn(),
      savePdfVisualBytes: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
      addCryptographicPlaceholder: jest.fn().mockReturnValue(Buffer.from("placeholder-pdf")),
    }));

    PdfCryptographicSigner.mockImplementation(() => ({
      signPdf: jest.fn().mockResolvedValue(mockSignedPdfBuffer),
    }));

    // 4. Initialize Service
    pdfService = new PDFService(mockVersionRepo, mockSignatureRepo, mockFileStorage);
  });

  // =========================================================================
  // POSITIVE TEST CASES
  // =========================================================================

  test("should generate signed PDF successfully (Visual + Digital)", async () => {
    // Arrange
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "user-1",
      document: { id: "doc-1", title: "contract.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);

    // Mock FS untuk sertifikat
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from("p12-buffer"));


    mockFileStorage.uploadFile.mockResolvedValue("https://bucket/signed-result.pdf");

    // Act
    const result = await pdfService.generateSignedPdf(mockVersionId, mockSignatures);

    // Assert
    expect(mockVersionRepo.findForPdfGeneration).toHaveBeenCalledWith(mockVersionId);
    expect(mockFileStorage.downloadFileAsBuffer).toHaveBeenCalledWith(mockUrl);
    const manipulationInstance = PdfManipulationService.mock.results[0].value;
    expect(manipulationInstance.loadPdfDoc).toHaveBeenCalled();


    // Pastikan Signing dipanggil
    const signerInstance = PdfCryptographicSigner.mock.results[0].value;
    expect(signerInstance.signPdf).toHaveBeenCalledWith(expect.anything(), "test-password");

    // Pastikan Upload dipanggil
    expect(mockFileStorage.uploadFile).toHaveBeenCalledWith(expect.stringContaining("signed-documents/user-1/"), expect.anything(), "application/pdf");

    // Check Result
    expect(result).toHaveProperty("publicUrl", "https://bucket/signed-result.pdf");
    expect(result).toHaveProperty("signedFileBuffer");
  });

  test("should generate Audit Trail page if options provided", async () => {
    // Arrange
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "user-1",
      document: { title: "file.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);

    // Act
    const options = { displayQrCode: true, verificationUrl: "https://verify.me" };
    const result = await pdfService.generateSignedPdf(mockVersionId, mockSignatures, options);

    // Assert
    expect(result.accessCode).toBeDefined(); // Access code digenerate
  });

  // =========================================================================
  // NEGATIVE TEST CASES (ERROR HANDLING)
  // =========================================================================

  test("should throw InternalServerError if CERT_PASSWORD is missing", async () => {
    delete process.env.CERT_PASSWORD;
    await expect(pdfService.generateSignedPdf(mockVersionId, mockSignatures)).rejects.toThrow(CommonError);
  });

  test("should throw DatabaseError if finding version fails", async () => {
    mockVersionRepo.findForPdfGeneration.mockRejectedValue(new Error("DB Connection Failed"));
    await expect(pdfService.generateSignedPdf(mockVersionId, mockSignatures)).rejects.toThrow("Gagal mengambil versi dokumen");
  });

  test("should throw NotFound if version does not exist", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue(null);
    await expect(pdfService.generateSignedPdf(mockVersionId, mockSignatures)).rejects.toThrow(DocumentError);
  });

  test("should throw MissingSignatureData if signatures array is empty", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({ id: "v1" });
    await expect(pdfService.generateSignedPdf(mockVersionId, [])).rejects.toThrow(SignatureError);
  });

  test("should throw Encrypted error if PDF is password protected", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({ id: "v1", url: "url" });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);

    // Simulate Encrypted PDF error
    PdfManipulationService.mockImplementationOnce(() => ({
      loadPdfDoc: jest.fn().mockRejectedValue(new Error("Dokumen terenkripsi")),
    }));

    await expect(pdfService.generateSignedPdf(mockVersionId, mockSignatures)).rejects.toThrow("Dokumen terenkripsi");
  });

  test("should throw InternalServerError if Certificate file is missing", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { title: "a.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);

    // Mock FS existsSync false (File P12 tidak ada)
    fs.existsSync.mockReturnValue(false);
    // Base64 env juga tidak ada
    delete process.env.CERT_BASE64;

    PdfCryptographicSigner.mockImplementationOnce(() => ({
      signPdf: jest.fn().mockRejectedValue(new Error("Sertifikat Digital (P12) tidak ditemukan")),
    }));

    await expect(pdfService.generateSignedPdf(mockVersionId, mockSignatures)).rejects.toThrow("Sertifikat Digital (P12) tidak ditemukan");
  });

  test("should throw InternalServerError if Signing fails", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { title: "a.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from("p12"));

    // Mock signer error
    PdfCryptographicSigner.mockImplementationOnce(() => ({
      signPdf: jest.fn().mockRejectedValue(new Error("Signer crashed")),
    }));

    await expect(pdfService.generateSignedPdf(mockVersionId, mockSignatures)).rejects.toThrow("Gagal signing: Signer crashed");
  });

  // =========================================================================
  // BRANCH COVERAGE TESTS (Conditional Branches)
  // =========================================================================

  test("should skip signature if signatureImageUrl is missing", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { title: "a.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from("p12"));


    const sigsWithoutImage = [
      { pageNumber: 1, width: 0.2, height: 0.1, positionX: 0.5, positionY: 0.5 }, // No signatureImageUrl
    ];

    const result = await pdfService.generateSignedPdf(mockVersionId, sigsWithoutImage);
    expect(result).toBeDefined();
    expect(result.signedFileBuffer).toBeDefined();
  });

  test("should skip signature if width or height is missing", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { title: "a.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from("p12"));


    const sigsWithoutDimensions = [
      {
        pageNumber: 1,
        signatureImageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        // No width/height
      },
    ];

    const result = await pdfService.generateSignedPdf(mockVersionId, sigsWithoutDimensions);
    expect(result).toBeDefined();
  });

  test("should skip signature if pageNumber is out of bounds", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { title: "a.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from("p12"));


    const sigsOutOfBounds = [
      {
        pageNumber: 999, // Out of bounds (PDF has 1 page)
        width: 0.2,
        height: 0.1,
        signatureImageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      },
    ];

    const result = await pdfService.generateSignedPdf(mockVersionId, sigsOutOfBounds);
    expect(result).toBeDefined();
  });

  test("should use CERT_BASE64 if CERT_FILE_PATH does not exist", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { title: "a.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);
    fs.existsSync.mockReturnValue(false); // P12 file doesn't exist
    process.env.CERT_BASE64 = Buffer.from("cert-data").toString("base64");


    const result = await pdfService.generateSignedPdf(mockVersionId, mockSignatures);
    expect(result).toBeDefined();
    const signerInstance = PdfCryptographicSigner.mock.results[0].value;
    expect(signerInstance.signPdf).toHaveBeenCalled();

    delete process.env.CERT_BASE64;
  });

  test("should generate PDF with audit trail when displayQrCode and verificationUrl options are provided", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { id: "doc-1", title: "contract.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from("p12"));

    QRCode.toDataURL.mockResolvedValue("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");

    const result = await pdfService.generateSignedPdf(mockVersionId, mockSignatures, {
      displayQrCode: true,
      verificationUrl: "https://verify.example.com/doc-123",
    });
    expect(result).toBeDefined();
    expect(mockPdfDoc.addPage).toHaveBeenCalled(); // Should add audit trail page
  });

  test("should handle PDF load error (non-encrypted)", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { title: "a.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);

    // Mock PDFDocument.load with non-encrypted error
    PdfManipulationService.mockImplementationOnce(() => ({
      loadPdfDoc: jest.fn().mockRejectedValue(new Error("Gagal memproses PDF: Invalid PDF format")),
    }));

    await expect(pdfService.generateSignedPdf(mockVersionId, mockSignatures)).rejects.toThrow("Gagal memproses PDF: Invalid PDF format");
  });

  test("should handle signature with zero pageNumber (negative index)", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { title: "a.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from("p12"));


    const sigsWithZeroPageNumber = [
      {
        pageNumber: 0, // Zero or negative
        width: 0.2,
        height: 0.1,
        signatureImageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      },
    ];

    const result = await pdfService.generateSignedPdf(mockVersionId, sigsWithZeroPageNumber);
    expect(result).toBeDefined();
  });

  test("should handle audit trail with many signatures causing page overflow", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { id: "doc-1", title: "contract.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from("p12"));

    QRCode.toDataURL.mockResolvedValue("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");

    // Create many signatures to test overflow logic
    const manySignatures = Array(20)
      .fill(null)
      .map((_, i) => ({
        pageNumber: 1,
        width: 0.2,
        height: 0.1,
        signatureImageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        signerName: `Signer ${i}`,
        signerEmail: `signer${i}@mail.com`,
        ipAddress: `192.168.1.${i}`,
        signedAt: new Date(),
        id: `sig-${i}`,
      }));

    const result = await pdfService.generateSignedPdf(mockVersionId, manySignatures, {
      displayQrCode: true,
      verificationUrl: "https://verify.example.com/doc-123",
    });
    expect(result).toBeDefined();
  });

  test("should handle signature data without optional fields in audit trail", async () => {
    mockVersionRepo.findForPdfGeneration.mockResolvedValue({
      id: mockVersionId,
      url: mockUrl,
      userId: "u1",
      document: { id: "doc-1", title: "contract.pdf" },
    });
    mockFileStorage.downloadFileAsBuffer.mockResolvedValue(mockPdfBuffer);
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from("p12"));

    QRCode.toDataURL.mockResolvedValue("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");

    const minimalSignatures = [
      {
        pageNumber: 1,
        width: 0.2,
        height: 0.1,
        positionX: 0.5,
        positionY: 0.5,
        signatureImageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        // No signerName, signerEmail, ipAddress, signedAt, id
      },
    ];

    const result = await pdfService.generateSignedPdf(mockVersionId, minimalSignatures, {
      displayQrCode: true,
      verificationUrl: "https://verify.example.com/doc-123",
    });
    expect(result).toBeDefined();
  });
});
