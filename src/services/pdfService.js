import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import pkg from "pdf-lib";
const { PDFDocument, PDFName, PDFNumber, PDFString, rgb, StandardFonts } = pkg;
import QRCode from "qrcode";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { SignPdf } from "@signpdf/signpdf";
import { P12Signer } from "@signpdf/signer-p12";
import { plainAddPlaceholder } from "@signpdf/placeholder-plain";

import DocumentError from "../errors/DocumentError.js";
import SignatureError from "../errors/SignatureError.js";
import CommonError from "../errors/CommonError.js";
import { AuditTrailGenerator } from "../infrastructure/pdf/AuditTrailGenerator.js";
import { createAsyncLimiter } from "../utils/asyncLimiter.js";
import { logMemoryUsage } from "../utils/memoryLogger.js";
import { assertSafeOutboundUrl, safeFetchBuffer } from "../utils/urlValidator.js";

/**
 * @file pdfService.js
 *
 * @description Implementasi sync PDF signing yang masih dipakai personal
 * signing, group finalize, dan package signing di flow lama (return
 * `signedFileBuffer` + `auditTrailBuffer`).
 *
 * Phase 2 catatan:
 * - Worker thread + queue memakai `pdfSigningCore.signPdfDocument` yang
 *   return metadata kecil (`publicUrl`, `accessCode`, `signedFileHash`,
 *   `auditTrailUrl`). Lihat `services/pdfSigningCore.js` dan
 *   `workers/pdfSigningThread.js`.
 * - File ini sengaja TIDAK direfaktor untuk pakai core, karena caller
 *   personal/group/package masih bergantung ke buffer return shape.
 *   Migrasi ke flow async dilakukan di Phase 4 (lihat
 *   docs/pdf-signing-worker-queue-implementation.md).
 */

/**
 * [BE-1] Cache P12 certificate buffer di module-level singleton.
 *
 * Sebelumnya: setiap kali `generateSignedPdf` di-call, kita lakukan
 * `fs.existsSync` + `fs.readFileSync` (sync I/O — block event loop) atau
 * `Buffer.from(env, 'base64')` (decode 4-8KB base64) ulang. Untuk batch
 * signing paket 5 dokumen = 5× read + 5× decode = waste ~50ms aggregate
 * dan event loop blocking.
 *
 * Sekarang: load sekali saat first call, cache di module scope. P12
 * buffer tidak akan berubah selama runtime — ini optimisasi pure tanpa
 * impact behavior.
 *
 * Reset utility (`_resetP12Cache`) di-export untuk testing — production
 * tidak perlu pakai ini.
 */
let cachedP12Buffer = null;
const PDF_SIGNING_CONCURRENCY = Number(process.env.PDF_SIGNING_CONCURRENCY || 1);
const limitPdfSigning = createAsyncLimiter(PDF_SIGNING_CONCURRENCY);
const MAX_SIGNATURE_IMAGE_BYTES = 512 * 1024; // 512KB max per signature image

// Deteksi format gambar via magic bytes.
const isPngBytes = (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isJpegBytes = (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

function getP12Buffer() {
  if (cachedP12Buffer) return cachedP12Buffer;

  const envCertPath = process.env.CERT_FILE_PATH || "./config/certificates/signer_cert.p12";
  const p12Path = path.resolve(process.cwd(), envCertPath);

  if (fs.existsSync(p12Path)) {
    cachedP12Buffer = fs.readFileSync(p12Path);
  } else if (process.env.CERT_BASE64) {
    cachedP12Buffer = Buffer.from(process.env.CERT_BASE64, "base64");
  } else {
    throw CommonError.InternalServerError("Sertifikat Digital (P12) tidak ditemukan.");
  }

  return cachedP12Buffer;
}

// Untuk testing — production tidak pakai
export function _resetP12Cache() {
  cachedP12Buffer = null;
}


function createLockedStampAnnotation(pdfDoc, page, embeddedImage, x, y, width, height) {
  const bbox = pdfDoc.context.obj([PDFNumber.of(0), PDFNumber.of(0), PDFNumber.of(width), PDFNumber.of(height)]);
  const xObjectMap = pdfDoc.context.obj({ Im0: embeddedImage.ref });
  const resources = pdfDoc.context.obj({ XObject: xObjectMap });
  const content = `q\n${width} 0 0 ${height} 0 0 cm /Im0 Do\nQ\n`;
  const formStream = pdfDoc.context.flateStream(Buffer.from(content), {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: bbox,
    Resources: resources,
  });
  const formRef = pdfDoc.context.register(formStream);
  const apDict = pdfDoc.context.obj({ N: formRef });
  const annotDict = pdfDoc.context.obj({
    Type: PDFName.of("Annot"),
    Subtype: PDFName.of("Stamp"),
    Rect: pdfDoc.context.obj([PDFNumber.of(x), PDFNumber.of(y), PDFNumber.of(x + width), PDFNumber.of(y + height)]),
    AP: apDict,
    F: PDFNumber.of(196),
  });
  const annotRef = pdfDoc.context.register(annotDict);
  const annots = page.node.Annots();
  if (annots) {
    annots.push(annotRef);
  } else {
    page.node.set(PDFName.of("Annots"), pdfDoc.context.obj([annotRef]));
  }
}

export class PDFService {
  constructor(versionRepository, signatureRepository, fileStorage) {
    this.versionRepository = versionRepository;
    this.signatureRepository = signatureRepository;
    this.fileStorage = fileStorage;
  }

  async generateSignedPdf(documentVersionId, signaturesToEmbed, options = {}) {
    return limitPdfSigning(() => this._generateSignedPdf(documentVersionId, signaturesToEmbed, options));
  }

  async _generateSignedPdf(documentVersionId, signaturesToEmbed, options = {}) {
    const pdfStartMemory = logMemoryUsage("pdf.sign.start", {
      documentVersionId,
      signatureCount: signaturesToEmbed?.length || 0,
      auditTrailMode: options.auditTrailMode || "embedded",
    });

    const certPassword = process.env.CERT_PASSWORD;
    if (!certPassword) throw CommonError.InternalServerError("Konfigurasi Error: CERT_PASSWORD belum diset.");

    // 1. Load Data
    const version = await this._loadPdfVersionForSigning(documentVersionId);
    if (!signaturesToEmbed?.length) throw SignatureError.MissingSignatureData();

    // 2. Load PDF
    const pdfDoc = await this._loadPdfDocument(version, documentVersionId, pdfStartMemory);

    // 3. Prepare + draw visual signatures.
    const signaturesToEmbedWithImages = await this._prepareSignaturesWithImages(pdfDoc, signaturesToEmbed);
    logMemoryUsage("pdf.sign.after-images", {
      documentVersionId,
      embeddedSignatureCount: signaturesToEmbedWithImages.filter(Boolean).length,
    }, pdfStartMemory);

    this._drawVisualSignatures(pdfDoc, signaturesToEmbedWithImages);

    // 4. Build audit data + generate audit trail (pre-signing).
    const buildAuditData = this._buildAuditDataFactory({
      version,
      pdfDoc,
      signaturesToEmbed,
      options,
      dataUriById: this._buildSignatureDataUriMap(signaturesToEmbedWithImages),
    });

    const audit = await this._prepareAuditTrailBeforeSigning(pdfDoc, options, buildAuditData);
    const accessCode = audit.accessCode;
    let auditTrailBuffer = audit.auditTrailBuffer;
    const auditMode = audit.auditMode;

    logMemoryUsage("pdf.sign.after-audit", {
      documentVersionId,
      auditTrailBytes: auditTrailBuffer?.length || 0,
      auditTrailMode: auditMode,
    }, pdfStartMemory);

    // 5. Digital Signing (Crypto)
    const signedPdfBuffer = await this._signPdfBuffer(pdfDoc, certPassword, documentVersionId, pdfStartMemory);

    // AUDIT-14/20: Untuk mode separate, generate audit trail SETELAH signing
    // sehingga signedHash bisa diisi.
    if (auditMode === "separate" && accessCode) {
      auditTrailBuffer = await this._generateSeparateAuditTrailAfterSigning(signedPdfBuffer, buildAuditData, accessCode);
    }

    // 6. Upload signed PDF
    const finalUrl = await this._uploadSignedPdf(version, signedPdfBuffer);

    logMemoryUsage("pdf.sign.after-upload", {
      documentVersionId,
      signedBytes: signedPdfBuffer.length,
      auditTrailBytes: auditTrailBuffer?.length || 0,
    }, pdfStartMemory);

    return {
      signedFileBuffer: signedPdfBuffer,
      publicUrl: finalUrl,
      accessCode: accessCode,
      auditTrailBuffer: auditTrailBuffer,
    };
  }

  /**
   * @private
   * Load versi dokumen (variant light) untuk signing. [M-11]
   */
  async _loadPdfVersionForSigning(documentVersionId) {
    let version;
    try {
      // [M-11] Pakai variant light — pdfService hanya butuh url, hash, userId,
      //   documentId, document.title. Tidak butuh signaturesPersonal/Group/packages.
      version = await this.versionRepository.findForPdfGeneration(documentVersionId);
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil versi dokumen: ${err.message}`);
    }
    if (!version) throw DocumentError.NotFound(`Versi dokumen ID '${documentVersionId}' tidak ditemukan.`);
    return version;
  }

  /**
   * @private
   * Download file + load ke PDFDocument. Map error encrypted ke domain error.
   */
  async _loadPdfDocument(version, documentVersionId, pdfStartMemory) {
    let pdfBuffer = await this.fileStorage.downloadFileAsBuffer(version.url);
    logMemoryUsage("pdf.sign.after-download", {
      documentVersionId,
      documentId: version.document?.id || version.documentId,
      docTitle: version.document?.title,
      originalBytes: pdfBuffer.length,
    }, pdfStartMemory);

    try {
      const pdfDoc = await PDFDocument.load(pdfBuffer);
      pdfBuffer = null;
      return pdfDoc;
    } catch (error) {
      pdfBuffer = null;
      if (error.message?.includes("is encrypted")) throw DocumentError.EncryptedFileNotAllowed("Dokumen terenkripsi");
      throw CommonError.InternalServerError(`Gagal memproses PDF: ${error.message}`);
    }
  }

  /**
   * @private
   * Ambil bytes gambar signature dari data URI atau HTTPS (lewat SSRF guard).
   * @returns {Promise<Buffer|null>} null bila format tidak dikenali / fetch gagal / ditolak guard.
   */
  async _getSignatureImageBytes(url) {
    if (url.startsWith("data:image/")) {
      // Base64 data URL — extract bytes
      const base64Data = url.replace(/^data:image\/[a-z+]+;base64,/, "");
      return Buffer.from(base64Data, "base64");
    }

    if (url.startsWith("https://")) {
      // [CR-5] Remote HTTPS URL — wajib lolos SSRF guard:
      //   1. Protokol harus https (cegah file://, gopher://, dll)
      //   2. Host harus di allowlist (Backblaze, Supabase, custom)
      //   3. DNS resolution tidak boleh ke private IP (cegah metadata service / DNS rebinding)
      //   4. Fetch dengan timeout 5 detik + size cap 1MB
      try {
        await assertSafeOutboundUrl(url);
      } catch (err) {
        console.warn(`[PDFService] URL ditolak SSRF guard: ${err.message}. Skipped.`);
        return null;
      }
      try {
        return await safeFetchBuffer(url, { timeoutMs: 5000, maxBytes: MAX_SIGNATURE_IMAGE_BYTES });
      } catch (err) {
        console.warn(`[PDFService] Gagal fetch image: ${err.message}. Skipped.`);
        return null;
      }
    }

    console.warn("[PDFService] Format signatureImageUrl tidak dikenali (harus data URI atau https://). Skipped.");
    return null;
  }

  /**
   * @private
   * Embed bytes gambar ke pdfDoc. Return { embeddedImage, imageMime }.
   */
  async _embedSignatureImageBytes(pdfDoc, imageBytes) {
    if (isPngBytes(imageBytes)) {
      return { embeddedImage: await pdfDoc.embedPng(imageBytes), imageMime: "png" };
    }
    if (isJpegBytes(imageBytes)) {
      return { embeddedImage: await pdfDoc.embedJpg(imageBytes), imageMime: "jpeg" };
    }
    // Coba PNG dulu, fallback ke JPG
    try {
      return { embeddedImage: await pdfDoc.embedPng(imageBytes), imageMime: "png" };
    } catch {
      return { embeddedImage: await pdfDoc.embedJpg(imageBytes), imageMime: "jpeg" };
    }
  }

  /**
   * @private
   * Resolve satu signature image: cache lookup → get bytes → size check →
   * embed → cache write. Return { embeddedImage, dataUri } atau null.
   */
  async _resolveSignatureImageForPdf(pdfDoc, signatureImageCache, sig) {
    const url = sig.signatureImageUrl;
    if (signatureImageCache.has(url)) return signatureImageCache.get(url);

    let imageBytes = await this._getSignatureImageBytes(url);
    if (!imageBytes) return null;

    // Validasi ukuran image (mencegah DoS via image besar)
    if (imageBytes.length > MAX_SIGNATURE_IMAGE_BYTES) {
      console.warn(`[PDFService] Signature image terlalu besar (${(imageBytes.length / 1024).toFixed(0)}KB > 512KB). Skipped.`);
      return null;
    }

    try {
      const { embeddedImage, imageMime } = await this._embedSignatureImageBytes(pdfDoc, imageBytes);
      // [BUG-AUDIT-IMG] Attach _resolvedDataUri supaya audit trail tidak
      // perlu re-fetch URL https. AuditTrailGenerator hardcode parse
      // data URI base64 (tidak support https), jadi kalau personal /
      // package signing pakai saved asset dari Backblaze, audit trail
      // tidak akan punya foto signature. Pre-resolve di sini biar single
      // fetch dipakai untuk visual embed + audit preview.
      const dataUri = `data:image/${imageMime};base64,${imageBytes.toString("base64")}`;
      const resolvedImage = { embeddedImage, dataUri };
      signatureImageCache.set(url, resolvedImage);
      imageBytes = null;
      return resolvedImage;
    } catch (err) {
      console.warn(`[PDFService] Gagal embed signature image: ${err.message}. Skipped.`);
      return null;
    }
  }

  /**
   * @private
   * Resolve + embed semua signature image.
   * Memory note: process sequentially and cache by URL/data URI within one
   * document, so repeated signatures do not fetch/decode/embed the same
   * image multiple times.
   */
  async _prepareSignaturesWithImages(pdfDoc, signaturesToEmbed) {
    const signatureImageCache = new Map();
    const signaturesToEmbedWithImages = [];

    for (const sig of signaturesToEmbed) {
      if (!sig.signatureImageUrl || !sig.width || !sig.height) {
        signaturesToEmbedWithImages.push(null);
        continue;
      }

      const resolvedImage = await this._resolveSignatureImageForPdf(pdfDoc, signatureImageCache, sig);
      signaturesToEmbedWithImages.push(resolvedImage
        ? { ...sig, embeddedImage: resolvedImage.embeddedImage, _resolvedDataUri: resolvedImage.dataUri }
        : null
      );
    }
    signatureImageCache.clear();
    return signaturesToEmbedWithImages;
  }

  /**
   * @private
   * Gambar visual signature ke halaman PDF (fit image ke box + centering).
   */
  _drawVisualSignatures(pdfDoc, signaturesToEmbedWithImages) {
    for (const sig of signaturesToEmbedWithImages) {
      if (!sig) continue;

      const pageIndex = sig.pageNumber - 1;
      if (pageIndex < 0 || pageIndex >= pdfDoc.getPageCount()) continue;

      const page = pdfDoc.getPage(pageIndex);
      const { width: pw, height: ph } = page.getSize();

      const boxWidth = sig.width * pw;
      const boxHeight = sig.height * ph;

      const { width: imgWidth, height: imgHeight } = sig.embeddedImage.size();
      const imgRatio = imgWidth / imgHeight;
      const boxRatio = boxWidth / boxHeight;

      let finalWidth, finalHeight;
      if (imgRatio > boxRatio) {
        finalWidth = boxWidth;
        finalHeight = finalWidth / imgRatio;
      } else {
        finalHeight = boxHeight;
        finalWidth = finalHeight * imgRatio;
      }

      // ✅ FIX: Centering gambar di dalam box (match frontend object-contain + flex center)
      const offsetX = (boxWidth - finalWidth) / 2;
      const offsetY = (boxHeight - finalHeight) / 2;

      const x = sig.positionX * pw + offsetX;
      const y_from_top = sig.positionY * ph + offsetY;
      const y = ph - y_from_top - finalHeight;

      createLockedStampAnnotation(pdfDoc, page, sig.embeddedImage, x, y, finalWidth, finalHeight);
    }
  }

  /**
   * @private
   * Build map id -> resolved data URI dari hasil visual embed (step 3).
   * [BUG-AUDIT-IMG] AuditTrailGenerator butuh data URI base64 (tidak support https).
   */
  _buildSignatureDataUriMap(signaturesToEmbedWithImages) {
    const dataUriById = new Map();
    for (const item of signaturesToEmbedWithImages) {
      if (item && item.id && item._resolvedDataUri) {
        dataUriById.set(item.id, item._resolvedDataUri);
      }
    }
    return dataUriById;
  }

  /**
   * @private
   * Factory builder audit data — closure atas version/pdfDoc/signatures/
   * options/dataUriById. accessCode & signedHash di-pass per panggilan.
   */
  _buildAuditDataFactory({ version, pdfDoc, signaturesToEmbed, options, dataUriById }) {
    const buildAuditSigner = (sig) => ({
      name: sig.signerName || "Unknown Signer",
      email: sig.signerEmail || "-",
      phoneNumber: sig.signerPhone || null,
      ipAddress: sig.ipAddress || "-",
      signedAt: sig.signedAt || sig.createdAt || new Date(),
      signerId: sig.id || null,
      method: sig.method || "canvas",
      verificationMethod: sig.verificationMethod || "Email, Account Authentication",
      // Prefer resolved data URI dari step 3 (jamin format data URI base64
      // yang AuditTrailGenerator support). Fallback ke raw signatureImageUrl
      // — kalau itu data URI juga akan diterima generator, kalau https
      // generator akan skip preview (bug lama, sekarang minim terjadi).
      signatureImageUrl: dataUriById.get(sig.id) || sig.signatureImageUrl || null,
    });

    return ({ signedHash = null, accessCode = null } = {}) => ({
      documentTitle: version.document?.title || "Untitled Document",
      documentId: version.document?.id || version.documentId,
      originalHash: version.hash || "-",
      signedHash,
      pageCount: pdfDoc.getPageCount(),
      proposerName: signaturesToEmbed[0]?.signerName || "Unknown",
      proposerEmail: signaturesToEmbed[0]?.signerEmail || "-",
      requestId: signaturesToEmbed[0]?.id || "-",
      verificationUrl: options.verificationUrl,
      accessCode,
      createdAt: options.createdAt || new Date(),
      completedAt: new Date(),
      ipAddress: signaturesToEmbed[0]?.ipAddress || "-",
      signers: signaturesToEmbed
        .filter((sig) => (sig.category || 'signing') === 'signing')
        .map(buildAuditSigner),
    });
  }

  /**
   * @private
   * Generate access code + audit trail sebelum signing.
   * Mode: "embedded" (default) = halaman di akhir PDF
   *       "separate" = PDF terpisah (return auditTrailBuffer)
   *       "none" = tanpa audit trail
   * @returns {Promise<{accessCode: string|null, auditTrailBuffer: Buffer|null, auditMode: string}>}
   */
  async _prepareAuditTrailBeforeSigning(pdfDoc, options, buildAuditData) {
    const auditMode = options.auditTrailMode || "embedded"; // "embedded" | "separate" | "none"
    let accessCode = null;
    let auditTrailBuffer = null;

    if (options.displayQrCode && options.verificationUrl && auditMode !== "none") {
      accessCode = crypto.randomBytes(3).toString("hex").toUpperCase();

      const auditData = buildAuditData({ accessCode }); // signedHash null untuk embedded mode
      const auditGenerator = new AuditTrailGenerator();

      if (auditMode === "embedded") {
        await auditGenerator.embedInDocument(pdfDoc, auditData);
      } else if (auditMode === "separate") {
        // Generate terpisah — akan di-upload setelah signing selesai
        auditTrailBuffer = await auditGenerator.generateSeparate(auditData);
      }
    }

    return { accessCode, auditTrailBuffer, auditMode };
  }

  /**
   * @private
   * Save visual PDF, tambah placeholder, lalu sign secara kriptografis.
   */
  async _signPdfBuffer(pdfDoc, certPassword, documentVersionId, pdfStartMemory) {
    let pdfVisualBytes = await pdfDoc.save({
      useObjectStreams: false, // JANGAN set ke true krena node-signpdf butuh struktur xref standar
      addDefaultFonts: true
    });
    logMemoryUsage("pdf.sign.after-visual-save", {
      documentVersionId,
      visualBytes: pdfVisualBytes.length,
    }, pdfStartMemory);

    let pdfWithPlaceholder = plainAddPlaceholder({
      pdfBuffer: Buffer.from(pdfVisualBytes),
      reason: "Digitally Signed by Signify System",
      contactInfo: "admin@signify.com",
      name: "Signify System",
      location: "Bandung, Indonesia",
      signatureLength: 32768,
    });
    pdfVisualBytes = null;

    // [BE-1] Pakai cached P12 buffer (lihat helper getP12Buffer di top file).
    // Sebelumnya inline fs.readFileSync setiap call → block event loop di
    // batch signing.
    const p12Buffer = getP12Buffer();

    let signedPdfBuffer;
    const placeholderBytes = pdfWithPlaceholder.length;
    try {
      const p12Signer = new P12Signer(p12Buffer, { passphrase: certPassword });
      const signPdf = new SignPdf();
      signedPdfBuffer = await signPdf.sign(pdfWithPlaceholder, p12Signer);
      pdfWithPlaceholder = null;
    } catch (err) {
      pdfWithPlaceholder = null;
      throw CommonError.InternalServerError(`Gagal signing: ${err.message}`);
    }

    logMemoryUsage("pdf.sign.after-crypto", {
      documentVersionId,
      placeholderBytes,
      signedBytes: signedPdfBuffer.length,
    }, pdfStartMemory);

    return signedPdfBuffer;
  }

  /**
   * @private
   * Regenerate audit trail terpisah setelah signing, dengan signedHash terisi.
   * [BUG-AUDIT-IMG] Reuse buildAuditData (yang pakai dataUriById lookup)
   * supaya foto signature tetap muncul di audit trail terpisah meski
   * source URL https Backblaze.
   */
  async _generateSeparateAuditTrailAfterSigning(signedPdfBuffer, buildAuditData, accessCode) {
    const { Hasher } = await import("../infrastructure/hashing/Hasher.js");
    const hasher = new Hasher();
    const signedHash = hasher.sha256Hex(signedPdfBuffer);

    const auditDataWithHash = buildAuditData({ signedHash, accessCode });
    const auditGenerator = new AuditTrailGenerator();
    return auditGenerator.generateSeparate(auditDataWithHash);
  }

  /**
   * @private
   * Upload signed PDF ke storage, return public URL.
   */
  async _uploadSignedPdf(version, signedPdfBuffer) {
    const documentOwnerId = version.userId;
    const ext = path.extname(version.document.title) || ".pdf";
    const uniqueName = `${crypto.randomBytes(16).toString("hex")}${ext}`;
    const signedPath = `signed-documents/${documentOwnerId}/${uniqueName}`;
    return this.fileStorage.uploadFile(signedPath, signedPdfBuffer, "application/pdf");
  }
}
