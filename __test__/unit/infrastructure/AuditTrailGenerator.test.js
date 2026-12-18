import { describe, it, expect } from "@jest/globals";
import { PDFDocument } from "pdf-lib";
import {
  AuditTrailGenerator,
  generateAccessCode,
} from "../../../src/infrastructure/pdf/AuditTrailGenerator.js";
import { maskIpAddress } from "../../../src/application/verification/VerificationHelper.js";

describe("generateAccessCode", () => {
  it("8 karakter alfanumerik tanpa karakter ambigu", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateAccessCode()).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    }
  });
});

describe("maskIpAddress", () => {
  it("menyamarkan IPv4, IPv6, dan loopback", () => {
    expect(maskIpAddress("103.21.44.9")).toBe("103.21.xxx.xxx");
    expect(maskIpAddress("::ffff:10.1.2.3")).toBe("10.1.xxx.xxx");
    expect(maskIpAddress("::1")).toBe("local (masked)");
    expect(maskIpAddress("2001:db8:85a3::1")).toBe("2001:db8:xxxx:xxxx");
    expect(maskIpAddress(null)).toBe("-");
  });
});

describe("AuditTrailGenerator", () => {
  const data = {
    documentTitle: "Kontrak \u201cKerja\u201d \u2014 2026",
    documentId: "doc-1",
    documentVersion: 2,
    originalHash: "a".repeat(64),
    signedHash: "b".repeat(64),
    pageCount: 3,
    proposerName: "Indra",
    proposerEmail: "indra@example.com",
    requestId: "11111111-1111-4111-8111-111111111111",
    verificationUrl: "https://wesign.test/verify/11111111-1111-4111-8111-111111111111",
    accessCode: "ABCD2345",
    createdAt: new Date("2026-12-18T10:38:02Z"),
    completedAt: new Date("2026-12-18T10:38:05Z"),
    ipAddress: "203.0.113.5",
    certificateIssuer: "WeSign Dev",
    certificateSerial: "01AB",
    certificateAlgorithm: "SHA-256 / RSA (PKCS#12)",
    signers: [
      {
        name: "Indra \u4e2d",
        email: "indra@example.com",
        ipAddress: "203.0.113.5",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0 \u2122",
        pageNumber: 1,
        consentText: "Saya menyetujui dokumen ini secara elektronik dan mengikat secara hukum.",
        consentTimestamp: new Date("2026-12-18T10:38:02Z"),
        signedAt: new Date("2026-12-18T10:38:02Z"),
        signerId: "sig-1",
        method: "canvas",
      },
    ],
  };

  it("menghasilkan PDF valid walau teks mengandung karakter non-Latin", async () => {
    const buffer = await new AuditTrailGenerator().generateSeparate(data);
    const doc = await PDFDocument.load(buffer);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(3);
  });
});
