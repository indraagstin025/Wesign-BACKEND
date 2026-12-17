import crypto from "node:crypto";
import { describe, it, expect, jest, beforeEach } from "@jest/globals";

jest.mock("../../../src/utils/pdfValidator.js", () => ({
  isPdfEncrypted: jest.fn().mockResolvedValue(false),
}));

import { verifyDirectUploadedPdf } from "../../../src/infrastructure/upload/verifyDirectUploadedPdf.js";
import { isPdfEncrypted } from "../../../src/utils/pdfValidator.js";

describe("verifyDirectUploadedPdf (Batch 2C direct upload hardening)", () => {
  const validPdfBuffer = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
  const validPdfHash = crypto.createHash("sha256").update(validPdfBuffer).digest("hex");

  beforeEach(() => {
    jest.clearAllMocks();
    isPdfEncrypted.mockResolvedValue(false);
  });

  it("menerima PDF valid dengan magic bytes %PDF dan SHA-256 cocok", async () => {
    const fileStorage = {
      downloadFileAsBuffer: jest.fn().mockResolvedValue(validPdfBuffer),
    };

    const result = await verifyDirectUploadedPdf({
      fileStorage,
      filePath: "documents/u1/file.pdf",
      maxFileSize: 1024 * 1024,
      clientHash: validPdfHash.toUpperCase(),
    });

    expect(fileStorage.downloadFileAsBuffer).toHaveBeenCalledWith("documents/u1/file.pdf");
    expect(result).toEqual({
      hash: validPdfHash,
      fileSize: validPdfBuffer.length,
      verifiedServerSide: true,
    });
  });

  it("menghitung SHA-256 authoritative di server meski clientHash kosong", async () => {
    const fileStorage = {
      downloadFileAsBuffer: jest.fn().mockResolvedValue(validPdfBuffer),
    };

    const result = await verifyDirectUploadedPdf({
      fileStorage,
      filePath: "documents/u1/file.pdf",
      maxFileSize: 1024 * 1024,
      clientHash: null,
    });

    expect(result.hash).toBe(validPdfHash);
    expect(result.verifiedServerSide).toBe(true);
  });

  it("menolak file non-PDF (mis. HTML/script) berkedok ekstensi .pdf", async () => {
    const fakePdf = Buffer.from("<html><script>alert(1)</script></html>");
    const fileStorage = {
      downloadFileAsBuffer: jest.fn().mockResolvedValue(fakePdf),
    };

    await expect(
      verifyDirectUploadedPdf({
        fileStorage,
        filePath: "documents/u1/evil.pdf",
        maxFileSize: 1024 * 1024,
      })
    ).rejects.toThrow("Isi file tidak valid");
  });

  it("menolak jika SHA-256 client tidak cocok dengan isi file aktual", async () => {
    const fileStorage = {
      downloadFileAsBuffer: jest.fn().mockResolvedValue(validPdfBuffer),
    };

    await expect(
      verifyDirectUploadedPdf({
        fileStorage,
        filePath: "documents/u1/file.pdf",
        maxFileSize: 1024 * 1024,
        clientHash: "a".repeat(64),
      })
    ).rejects.toThrow("Checksum SHA-256 tidak cocok");
  });

  it("menolak jika ukuran fisik file melebihi batas maxFileSize", async () => {
    const fileStorage = {
      downloadFileAsBuffer: jest.fn().mockResolvedValue(validPdfBuffer),
    };

    await expect(
      verifyDirectUploadedPdf({
        fileStorage,
        filePath: "documents/u1/big.pdf",
        maxFileSize: 10,
      })
    ).rejects.toThrow("Ukuran file melebihi batas maksimal");
  });

  it("menolak file kosong", async () => {
    const fileStorage = {
      downloadFileAsBuffer: jest.fn().mockResolvedValue(Buffer.alloc(0)),
    };

    await expect(
      verifyDirectUploadedPdf({
        fileStorage,
        filePath: "documents/u1/empty.pdf",
        maxFileSize: 1024 * 1024,
      })
    ).rejects.toThrow("File yang diunggah kosong");
  });

  it("menolak PDF terproteksi kata sandi / terenkripsi", async () => {
    isPdfEncrypted.mockResolvedValueOnce(true);
    const fileStorage = {
      downloadFileAsBuffer: jest.fn().mockResolvedValue(validPdfBuffer),
    };

    await expect(
      verifyDirectUploadedPdf({
        fileStorage,
        filePath: "documents/u1/locked.pdf",
        maxFileSize: 1024 * 1024,
      })
    ).rejects.toThrow("terproteksi kata sandi");
  });

  it("fallback defensif jika mock storage tidak mengimplementasikan downloadFileAsBuffer", async () => {
    const result = await verifyDirectUploadedPdf({
      fileStorage: {},
      filePath: "documents/u1/mock.pdf",
      maxFileSize: 1024 * 1024,
      clientHash: validPdfHash,
    });

    expect(result).toEqual({
      hash: validPdfHash,
      fileSize: null,
      verifiedServerSide: false,
    });
  });
});
