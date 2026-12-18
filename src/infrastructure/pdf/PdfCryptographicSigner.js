import fs from "node:fs";
import path from "node:path";
import forge from "node-forge";
import CommonError from "../../errors/CommonError.js";
import { SignPdf } from "@signpdf/signpdf";
import { P12Signer } from "@signpdf/signer-p12";

// [P1-02] Durasi maksimal cache P12 buffer di memori (ms).
// Setelah timeout, buffer di-wipe otomatis untuk mengurangi exposure window.
const P12_CACHE_TTL_MS = 15 * 60 * 1000; // 15 menit

/**
 * [P1-03] Validasi sertifikat X.509 dari P12 keystore.
 *
 * Cek:
 *   1. P12 bisa di-parse dengan password yang diberikan.
 *   2. Mengandung minimal 1 sertifikat leaf.
 *   3. Sertifikat tidak expired (notBefore <= now <= notAfter).
 *   4. Key Usage mencakup digitalSignature atau nonRepudiation.
 *
 * Ini BUKAN validasi chain-of-trust penuh (CRL/OCSP) — hanya memastikan
 * sertifikat yang dipakai masih valid secara temporal dan punya key usage
 * yang tepat untuk document signing.
 *
 * @param {Buffer} p12Buffer - Raw P12/PFX buffer
 * @param {string} passphrase - Password P12
 * @throws {CommonError} Bila validasi gagal
 */
function validateX509Certificate(p12Buffer, passphrase) {
  let p12Asn1;
  try {
    const p12Der = forge.util.decode64(p12Buffer.toString("base64"));
    p12Asn1 = forge.asn1.fromDer(p12Der);
  } catch {
    throw CommonError.InternalServerError(
      "Sertifikat P12 corrupt atau format tidak valid."
    );
  }

  let p12;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, passphrase);
  } catch {
    throw CommonError.InternalServerError(
      "Gagal membuka P12 keystore. Password salah atau file rusak."
    );
  }

  // Ambil semua sertifikat dari safeContents
  const certs = [];
  for (const content of p12.safeContents || []) {
    for (const bag of content.safeBags || []) {
      if (bag.type === forge.pki.oids.certBag && bag.cert) {
        certs.push(bag.cert);
      }
    }
  }

  if (certs.length === 0) {
    throw CommonError.InternalServerError(
      "P12 keystore tidak mengandung sertifikat X.509."
    );
  }

  // Gunakan sertifikat pertama (leaf cert) untuk validasi
  const leafCert = certs[0];
  const now = new Date();

  if (leafCert.validity.notBefore > now) {
    throw CommonError.InternalServerError(
      `Sertifikat signing belum berlaku. NotBefore: ${leafCert.validity.notBefore.toISOString()}`
    );
  }

  if (leafCert.validity.notAfter < now) {
    throw CommonError.InternalServerError(
      `Sertifikat signing sudah expired. NotAfter: ${leafCert.validity.notAfter.toISOString()}`
    );
  }

  // [P1-03] Validasi Key Usage extension (OID 2.5.29.15).
  // Untuk document signing, minimal butuh digitalSignature atau nonRepudiation.
  const keyUsageExt = leafCert.extensions.find(
    (ext) => ext.id === "2.5.29.15"
  );
  if (keyUsageExt) {
    const bits = keyUsageExt.value;
    // Bit 0 = digitalSignature, Bit 1 = nonRepudiation (contentCommitment)
    // forge menyimpan sebagai hex string; cek bit positions.
    const hasDigitalSignature = (bits.charCodeAt(0) & 0x80) !== 0;
    const hasNonRepudiation = (bits.charCodeAt(0) & 0x40) !== 0;
    if (!hasDigitalSignature && !hasNonRepudiation) {
      throw CommonError.InternalServerError(
        "Sertifikat signing tidak memiliki Key Usage digitalSignature/nonRepudiation."
      );
    }
  }
  // Bila extension tidak ada, skip check (beberapa self-signed cert tidak include KU).
  const issuerCn = leafCert.issuer?.getField?.("CN")?.value;
  const issuerFallback = leafCert.issuer?.attributes
    ?.map((a) => `${a.shortName || a.name}=${a.value}`)
    .join(", ");
  const subjectCn = leafCert.subject?.getField?.("CN")?.value;

  return {
    issuer: issuerCn || issuerFallback || "Self-Signed Certificate",
    subject: subjectCn || issuerCn || "WeSign Signer",
    serialNumber: leafCert.serialNumber ? String(leafCert.serialNumber).toUpperCase() : null,
    algorithm: "SHA-256 / RSA (PKCS#12)",
    notBefore: leafCert.validity?.notBefore || null,
    notAfter: leafCert.validity?.notAfter || null,
  };
}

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
    // [P1-02] Timer reference untuk auto-cleanup cache.
    this._cacheTimer = null;
    // [P1-03] Track apakah sertifikat sudah divalidasi di cache cycle ini.
    this._certValidated = false;
    this._certMetadata = null;
  }

  /**
   * [P1-02] Schedule auto-wipe cached P12 buffer setelah TTL.
   * Setiap kali cache di-set/di-refresh, timer di-reset.
   */
  _scheduleCacheCleanup() {
    if (this._cacheTimer) {
      clearTimeout(this._cacheTimer);
    }
    this._cacheTimer = setTimeout(() => {
      this.resetP12Cache();
    }, P12_CACHE_TTL_MS);
    // Prevent timer dari menahan Node.js exit
    if (this._cacheTimer.unref) {
      this._cacheTimer.unref();
    }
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

    // Reset flag validasi saat load baru
    this._certValidated = false;
    this._certMetadata = null;
    this._scheduleCacheCleanup();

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
    // [P1-02] Securely wipe buffer sebelum nullify
    if (this.cachedP12Buffer) {
      this.cachedP12Buffer.fill(0);
    }
    this.cachedP12Buffer = null;
    this._certValidated = false;
    this._certMetadata = null;
    if (this._cacheTimer) {
      clearTimeout(this._cacheTimer);
      this._cacheTimer = null;
    }
  }

  /**
   * [P1-03] Validasi sertifikat X.509 sebelum signing.
   * Hasil validasi di-cache selama P12 buffer belum di-reset,
   * supaya tidak perlu parse ulang setiap request.
   */
  ensureCertificateValid(password) {
    if (this._certValidated) return this._certMetadata;
    const p12Buffer = this.getP12Buffer();
    this._certMetadata = validateX509Certificate(p12Buffer, password);
    this._certValidated = true;
    return this._certMetadata;
  }

  /**
   * Mengambil metadata X.509 (issuer, subject, serialNumber, algorithm) untuk Audit Trail.
   * Best-effort: jika sertifikat tidak tersedia di environment test mock, return null.
   */
  getCertificateMetadata(password) {
    try {
      return this.ensureCertificateValid(password);
    } catch {
      return null;
    }
  }

  async signPdf(pdfWithPlaceholderBuffer, certPassword) {
    // [P1-03] Validasi sertifikat dulu sebelum pakai untuk signing
    this.ensureCertificateValid(certPassword);
    const p12Buffer = this.getP12Buffer();
    return await signPdfWithPrivateKey(pdfWithPlaceholderBuffer, p12Buffer, certPassword);
  }
}

export default PdfCryptographicSigner;
