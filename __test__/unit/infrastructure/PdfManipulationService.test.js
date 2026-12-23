import { describe, it, expect } from "@jest/globals";
import { PDFDocument } from "pdf-lib";
import forge from "node-forge";
import { SignPdf } from "@signpdf/signpdf";
import { P12Signer } from "@signpdf/signer-p12";
import { extractSignature, findByteRange } from "@signpdf/utils";
import { PdfManipulationService } from "../../../src/infrastructure/pdf/PdfManipulationService.js";

function createTestP12Buffer(password = "test-pass") {
  const keys = forge.pki.rsa.generateKeyPair(1024);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  const attrs = [{ name: "commonName", value: "WeSign Test" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());

  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, cert, password, {
    algorithm: "3des",
  });
  const p12Der = forge.asn1.toDer(p12Asn1).getBytes();
  return Buffer.from(p12Der, "binary");
}

describe("PdfManipulationService.savePdfWithCryptographicPlaceholder", () => {
  const service = new PdfManipulationService();
  const p12Buffer = createTestP12Buffer("secret123");

  it("menyematkan placeholder pdf-lib yang bisa ditandatangani @signpdf/signpdf", async () => {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([595, 842]);

    const pdfWithPlaceholder = await service.savePdfWithCryptographicPlaceholder(pdfDoc);
    const { byteRangePlaceholder } = findByteRange(pdfWithPlaceholder);
    expect(byteRangePlaceholder).toBeTruthy();

    const signed = await new SignPdf().sign(
      pdfWithPlaceholder,
      new P12Signer(p12Buffer, { passphrase: "secret123" }),
    );
    expect(Buffer.isBuffer(signed)).toBe(true);

    const extracted = extractSignature(signed);
    expect(extracted.signature.length).toBeGreaterThan(100);

    const reloaded = await PDFDocument.load(signed);
    expect(reloaded.getPageCount()).toBe(1);
  });

  it("tetap kompatibel pada PDF yang sudah memiliki AcroForm dan disimpan ulang (object streams)", async () => {
    // Simulasi PDF modern (Word/Google Docs/Canva) dengan AcroForm + object streams
    const source = await PDFDocument.create();
    const page = source.addPage([595, 842]);
    const form = source.getForm();
    const field = form.createTextField("existing.field");
    field.setText("Sudah ada");
    field.addToPage(page, { x: 50, y: 700, width: 200, height: 24 });
    const compressedBytes = await source.save({ useObjectStreams: true });

    const loaded = await service.loadPdfDoc(compressedBytes);
    const pdfWithPlaceholder = await service.savePdfWithCryptographicPlaceholder(loaded);
    const signed = await new SignPdf().sign(
      pdfWithPlaceholder,
      new P12Signer(p12Buffer, { passphrase: "secret123" }),
    );

    const extracted = extractSignature(signed);
    expect(extracted.signature.length).toBeGreaterThan(100);
  });
});
