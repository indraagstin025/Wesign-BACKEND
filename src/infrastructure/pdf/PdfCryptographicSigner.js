import fs from "node:fs";
import path from "node:path";
import CommonError from "../../errors/CommonError.js";
import { SignPdf } from "@signpdf/signpdf";
import { P12Signer } from "@signpdf/signer-p12";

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
    const p12Signer = new P12Signer(p12Buffer, { passphrase: certPassword });
    const signPdf = new SignPdf();
    
    return await signPdf.sign(pdfWithPlaceholderBuffer, p12Signer);
  }
}
