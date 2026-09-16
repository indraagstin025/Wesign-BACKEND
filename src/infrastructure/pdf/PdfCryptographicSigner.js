import fs from "node:fs";
import path from "node:path";
import CommonError from "../../errors/CommonError.js";
import { SignPdf } from "@signpdf/signpdf";
import { P12Signer } from "@signpdf/signer-p12";

/**
 * Eksekusi penandatanganan kriptografis dengan pembersihan memori seketika (Zero-Memory Wipe).
 * Memitigasi kerentanan CWE-226 (Sensitive Information in Unallocated Memory / Buffer residual).
 * 
 * @param {Buffer} pdfBuffer - Buffer PDF yang telah memuat cryptographic placeholder
 * @param {Buffer} p12Buffer - Buffer file sertifikat .p12 / .pfx
 * @param {string|Buffer} p12Password - Password sertifikat .p12
 * @returns {Promise<Buffer>}
 */
export async function signPdfWithPrivateKey(pdfBuffer, p12Buffer, p12Password) {
  const passwordBuffer = Buffer.isBuffer(p12Password)
    ? Buffer.from(p12Password)
    : Buffer.from(p12Password || "", "utf-8");

  let p12Signer = null;
  try {
    const passphrase = passwordBuffer.toString("utf-8");
    p12Signer = new P12Signer(p12Buffer, { passphrase });
    const signPdf = new SignPdf();
    return await signPdf.sign(pdfBuffer, p12Signer);
  } finally {
    // ZERO-MEMORY WIPE: Timpa memori Buffer dengan angka 0 seketika (CWE-226)
    passwordBuffer.fill(0);
    if (p12Signer?.options) {
      p12Signer.options.passphrase = "";
    }
  }
}

export class PdfCryptographicSigner {
  constructor() {
    this.cachedP12Buffer = null;
  }

  getP12Buffer() {
    if (this.cachedP12Buffer) return this.cachedP12Buffer;

    const envCertPath = process.env.CERT_FILE_PATH || "./config/certificates/signer_cert.p12";
    const p12Path = path.resolve(process.cwd(), envCertPath);

    if (fs.existsSync(p12Path)) {
      this.cachedP12Buffer = fs.readFileSync(p12Path);
    } else if (process.env.CERT_BASE64) {
      this.cachedP12Buffer = Buffer.from(process.env.CERT_BASE64, "base64");
    } else {
      throw CommonError.InternalServerError("Sertifikat Digital (P12) tidak ditemukan.");
    }

    return this.cachedP12Buffer;
  }

  getPdfSigningCertPassword() {
    const certPassword = process.env.CERT_PASSWORD;
    if (!certPassword) {
      throw CommonError.InternalServerError("Konfigurasi Error: CERT_PASSWORD belum diset.");
    }
    return certPassword;
  }

  resetP12Cache() {
    this.cachedP12Buffer = null;
  }

  async signPdf(pdfWithPlaceholderBuffer, certPassword) {
    const p12Buffer = this.getP12Buffer();
    return await signPdfWithPrivateKey(pdfWithPlaceholderBuffer, p12Buffer, certPassword);
  }
}

export default PdfCryptographicSigner;
