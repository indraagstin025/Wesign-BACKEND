// File: services/pdfSigningCore.js

import pkg from "pdf-lib";
const { PDFDocument, PDFName, PDFNumber } = pkg;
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
import { AuditTrailUploader } from "../infrastructure/pdf/AuditTrailUploader.js";
import { Hasher } from "../infrastructure/hashing/Hasher.js";
import { logMemoryUsage } from "../utils/memoryLogger.js";
import { assertSafeOutboundUrl, safeFetchBuffer } from "../utils/urlValidator.js";

/**
 * @file pdfSigningCore.js
 *
 * @description Core PDF signing logic, hasil ekstraksi dari `PDFService._generateSignedPdf`.
 *
 * Tujuan ekstraksi:
 * - Bisa dijalankan di Worker Thread agar memory pdf-lib/@signpdf/image
 *   buffer dapat dilepas saat thread di-terminate.
 * - Return contract dipersempit jadi metadata kecil (`publicUrl`, `accessCode`,
 *   `signedFileHash`, `auditTrailUrl`) supaya API service tidak menerima
 *   buffer besar dari worker.
 *
 * Catatan kompatibilitas:
 * - `PDFService.generateSignedPdf` di flow lama tetap mempertahankan return
 *   shape lama (`signedFileBuffer`/`auditTrailBuffer`) sampai Phase 4
 *   memigrasi seluruh caller. Lihat `pdfService.js`.
 *
 * Catatan worker thread:
 * - Modul ini sengaja TIDAK menyimpan state kelas. `signPdfDocument` adalah
 *   fungsi murni yang menerima dependency dan options. Worker thread
 *   menyusun dependency-nya sendiri (versionRepository, fileStorage,
 *   hasher, auditTrailUploader) dan memanggilnya per job.
 */

const MAX_SIGNATURE_IMAGE_BYTES = 512 * 1024; // 512KB max per signature image

// Deteksi format gambar via magic bytes.
const isPngBytes = (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isJpegBytes = (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

// ─── P12 cert cache (process-scoped) ─────────────────────────────────────
let cachedP12Buffer = null;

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

export function _resetP12Cache() {
  cachedP12Buffer = null;
}

// ─── Visual signature stamp annotation ──────────────────────────────────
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
    Rect: pdfDoc.context.obj([
      PDFNumber.of(x),
      PDFNumber.of(y),
      PDFNumber.of(x + width),
      PDFNumber.of(y + height),
    ]),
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

// ─── Helper: validasi dependency & cert ─────────────────────────────────
function assertPdfSigningDependencies({ versionRepository, fileStorage }) {
  if (!versionRepository) {
    throw CommonError.InternalServerError("pdfSigningCore: versionRepository wajib disediakan.");
  }
  if (!fileStorage) {
    throw CommonError.InternalServerError("pdfSigningCore: fileStorage wajib disediakan.");
  }
}

function getPdfSigningCertPassword() {
  const certPassword = process.env.CERT_PASSWORD;
  if (!certPassword) {
    throw CommonError.InternalServerError("Konfigurasi Error: CERT_PASSWORD belum diset.");
  }
  return certPassword;
}

// ─── Helper: load version & PDF ─────────────────────────────────────────
async function loadVersionForPdfSigning(versionRepository, documentVersionId, signaturesToEmbed) {
  let version;
  try {
    version = await versionRepository.findForPdfGeneration(documentVersionId);
  } catch (err) {
    throw CommonError.DatabaseError(`Gagal mengambil versi dokumen: ${err.message}`);
  }
  if (!version) {
    throw DocumentError.NotFound(`Versi dokumen ID '${documentVersionId}' tidak ditemukan.`);
  }
  if (!signaturesToEmbed?.length) {
    throw SignatureError.MissingSignatureData();
  }
  return version;
}

async function loadPdfDocForSigning(fileStorage, version, memoryContext, pdfStartMemory) {
  let pdfBuffer = await fileStorage.downloadFileAsBuffer(version.url);
  logMemoryUsage(
    "pdf.sign.after-download",
    {
      ...memoryContext,
      documentId: version.document?.id || version.documentId,
      docTitle: version.document?.title,
      originalBytes: pdfBuffer.length,
    },
    pdfStartMemory,
  );

  try {
    const pdfDoc = await PDFDocument.load(pdfBuffer);
    pdfBuffer = null;
    return pdfDoc;
  } catch (error) {
    pdfBuffer = null;
    if (error.message?.includes("is encrypted")) {
      throw DocumentError.EncryptedFileNotAllowed("Dokumen terenkripsi");
    }
    throw CommonError.InternalServerError(`Gagal memproses PDF: ${error.message}`);
  }
}

// ─── Helper: signature image resolver ───────────────────────────────────
/**
 * Ambil bytes gambar dari data URI atau HTTPS (lewat SSRF guard).
 * @returns {Promise<Buffer|null>}
 */
async function getSignatureImageBytes(url, logPrefix) {
  if (url.startsWith("data:image/")) {
    const base64Data = url.replace(/^data:image\/[a-z+]+;base64,/, "");
    return Buffer.from(base64Data, "base64");
  }

  if (url.startsWith("https://")) {
    try {
      await assertSafeOutboundUrl(url);
    } catch (err) {
      console.warn(`${logPrefix} URL ditolak SSRF guard: ${err.message}. Skipped.`);
      return null;
    }
    try {
      return await safeFetchBuffer(url, { timeoutMs: 5000, maxBytes: MAX_SIGNATURE_IMAGE_BYTES });
    } catch (err) {
      console.warn(`${logPrefix} Gagal fetch image: ${err.message}. Skipped.`);
      return null;
    }
  }

  console.warn(`${logPrefix} Format signatureImageUrl tidak dikenali (harus data URI atau https://). Skipped.`);
  return null;
}

async function embedSignatureImageBytes(pdfDoc, imageBytes) {
  if (isPngBytes(imageBytes)) {
    return { embeddedImage: await pdfDoc.embedPng(imageBytes), imageMime: "png" };
  }
  if (isJpegBytes(imageBytes)) {
    return { embeddedImage: await pdfDoc.embedJpg(imageBytes), imageMime: "jpeg" };
  }
  try {
    return { embeddedImage: await pdfDoc.embedPng(imageBytes), imageMime: "png" };
  } catch {
    return { embeddedImage: await pdfDoc.embedJpg(imageBytes), imageMime: "jpeg" };
  }
}

async function resolveSignatureImage({ pdfDoc, sig, signatureImageCache, logPrefix }) {
  const url = sig.signatureImageUrl;
  if (signatureImageCache.has(url)) return signatureImageCache.get(url);

  let imageBytes = await getSignatureImageBytes(url, logPrefix);
  if (!imageBytes) return null;

  if (imageBytes.length > MAX_SIGNATURE_IMAGE_BYTES) {
    console.warn(
      `${logPrefix} Signature image terlalu besar (${(imageBytes.length / 1024).toFixed(0)}KB > 512KB). Skipped.`,
    );
    return null;
  }

  try {
    const { embeddedImage, imageMime } = await embedSignatureImageBytes(pdfDoc, imageBytes);
    const dataUri = `data:image/${imageMime};base64,${imageBytes.toString("base64")}`;
    const resolvedImage = { embeddedImage, dataUri };
    signatureImageCache.set(url, resolvedImage);
    imageBytes = null;
    return resolvedImage;
  } catch (err) {
    console.warn(`${logPrefix} Gagal embed signature image: ${err.message}. Skipped.`);
    return null;
  }
}

async function prepareSignaturesWithImages({ pdfDoc, signaturesToEmbed, logPrefix }) {
  const signatureImageCache = new Map();
  const signaturesToEmbedWithImages = [];

  for (const sig of signaturesToEmbed) {
    if (!sig.signatureImageUrl || !sig.width || !sig.height) {
      signaturesToEmbedWithImages.push(null);
      continue;
    }
    const resolvedImage = await resolveSignatureImage({ pdfDoc, sig, signatureImageCache, logPrefix });
    signaturesToEmbedWithImages.push(
      resolvedImage
        ? {
            ...sig,
            embeddedImage: resolvedImage.embeddedImage,
            _resolvedDataUri: resolvedImage.dataUri,
          }
        : null,
    );
  }
  signatureImageCache.clear();
  return signaturesToEmbedWithImages;
}

function drawVisualSignatures(pdfDoc, signaturesToEmbedWithImages) {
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

    const offsetX = (boxWidth - finalWidth) / 2;
    const offsetY = (boxHeight - finalHeight) / 2;

    const x = sig.positionX * pw + offsetX;
    const yFromTop = sig.positionY * ph + offsetY;
    const y = ph - yFromTop - finalHeight;

    createLockedStampAnnotation(pdfDoc, page, sig.embeddedImage, x, y, finalWidth, finalHeight);
  }
}

// ─── Helper: audit data factory ─────────────────────────────────────────
function buildSignatureDataUriMap(signaturesToEmbedWithImages) {
  const dataUriById = new Map();
  for (const item of signaturesToEmbedWithImages) {
    if (item && item.id && item._resolvedDataUri) {
      dataUriById.set(item.id, item._resolvedDataUri);
    }
  }
  return dataUriById;
}

function buildAuditDataFactory({ version, pdfDoc, signaturesToEmbed, options, dataUriById }) {
  const buildAuditSigner = (sig) => ({
    name: sig.signerName || "Unknown Signer",
    email: sig.signerEmail || "-",
    phoneNumber: sig.signerPhone || null,
    ipAddress: sig.ipAddress || "-",
    signedAt: sig.signedAt || sig.createdAt || new Date(),
    signerId: sig.id || null,
    method: sig.method || "canvas",
    verificationMethod: sig.verificationMethod || "Email, Account Authentication",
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
      .filter((sig) => (sig.category || "signing") === "signing")
      .map(buildAuditSigner),
  });
}

/**
 * Generate access code + audit trail sebelum signing.
 * @returns {Promise<{accessCode: string|null, auditTrailBuffer: Buffer|null, auditMode: string}>}
 */
async function prepareAuditTrailBeforeSigning(pdfDoc, options, buildAuditData) {
  const auditMode = options.auditTrailMode || "embedded";
  let accessCode = null;
  let auditTrailBuffer = null;

  if (options.displayQrCode && options.verificationUrl && auditMode !== "none") {
    accessCode = crypto.randomBytes(3).toString("hex").toUpperCase();
    const auditData = buildAuditData({ accessCode });
    const auditGenerator = new AuditTrailGenerator();

    if (auditMode === "embedded") {
      await auditGenerator.embedInDocument(pdfDoc, auditData);
    } else if (auditMode === "separate") {
      auditTrailBuffer = await auditGenerator.generateSeparate(auditData);
    }
  }

  return { accessCode, auditTrailBuffer, auditMode };
}

// ─── Helper: crypto signing ─────────────────────────────────────────────
async function signPdfWithCertificate(pdfDoc, certPassword, memoryContext, pdfStartMemory) {
  let pdfVisualBytes = await pdfDoc.save({
    useObjectStreams: false,
    addDefaultFonts: true,
  });
  logMemoryUsage(
    "pdf.sign.after-visual-save",
    { ...memoryContext, visualBytes: pdfVisualBytes.length },
    pdfStartMemory,
  );

  let pdfWithPlaceholder = plainAddPlaceholder({
    pdfBuffer: Buffer.from(pdfVisualBytes),
    reason: "Digitally Signed by Signify System",
    contactInfo: "admin@signify.com",
    name: "Signify System",
    location: "Bandung, Indonesia",
    signatureLength: 32768,
  });
  pdfVisualBytes = null;

  const p12Buffer = getP12Buffer();

  let signedPdfBuffer;
  try {
    const p12Signer = new P12Signer(p12Buffer, { passphrase: certPassword });
    const signPdf = new SignPdf();
    signedPdfBuffer = await signPdf.sign(pdfWithPlaceholder, p12Signer);
    pdfWithPlaceholder = null;
  } catch (err) {
    pdfWithPlaceholder = null;
    throw CommonError.InternalServerError(`Gagal signing: ${err.message}`);
  }

  logMemoryUsage(
    "pdf.sign.after-crypto",
    { ...memoryContext, signedBytes: signedPdfBuffer.length },
    pdfStartMemory,
  );

  return signedPdfBuffer;
}

// ─── Public entrypoint ──────────────────────────────────────────────────

/**
 * Sign a PDF document end-to-end and upload artifacts. Returns small metadata.
 *
 * @param {object} deps
 * @param {object} deps.versionRepository - Wajib expose `findForPdfGeneration(versionId)`.
 * @param {object} deps.fileStorage       - Wajib expose `downloadFileAsBuffer(url)` dan `uploadFile(path, buffer, contentType)`.
 * @param {object} [deps.hasher]          - Default `new Hasher()`.
 * @param {object} [deps.auditTrailUploader] - Default `new AuditTrailUploader(fileStorage)`.
 * @param {object} [deps.logContext]      - Field tambahan untuk log memory ({ jobId, threadId, ... }).
 *
 * @param {object} params
 * @param {string} params.documentVersionId
 * @param {Array<object>} params.signaturesToEmbed
 * @param {object} [params.options]
 * @param {boolean} [params.options.displayQrCode]
 * @param {string} [params.options.verificationUrl]
 * @param {"embedded"|"separate"|"none"} [params.options.auditTrailMode]
 * @param {Date} [params.options.createdAt]
 * @param {object} [params.storageKeys]
 * @param {string} [params.storageKeys.signedPdfKey] - Key deterministic untuk signed PDF.
 *   Wajib diisi oleh worker job (`signed-documents/{userId}/jobs/{jobId}/{documentId}.pdf`)
 *   supaya retry job yang sama overwrite file yang sama, bukan membuat orphan baru.
 *   Bila kosong, fallback ke key acak lama (kompatibilitas flow non-job).
 * @param {string} [params.storageKeys.auditTrailKey] - Key deterministic untuk audit trail.
 *
 * @returns {Promise<{ publicUrl: string, accessCode: string|null, signedFileHash: string, auditTrailUrl: string|null }>}
 */
export async function signPdfDocument({
  versionRepository,
  fileStorage,
  hasher = new Hasher(),
  auditTrailUploader,
  logContext = {},
}, { documentVersionId, signaturesToEmbed, options = {}, storageKeys = {} } = {}) {
  assertPdfSigningDependencies({ versionRepository, fileStorage });
  const uploader = auditTrailUploader || new AuditTrailUploader(fileStorage);
  const memoryContext = { documentVersionId, ...logContext };
  const certPassword = getPdfSigningCertPassword();
  const logPrefix = "[pdfSigningCore]";

  const pdfStartMemory = logMemoryUsage("pdf.sign.start", {
    ...memoryContext,
    signatureCount: signaturesToEmbed?.length || 0,
    auditTrailMode: options.auditTrailMode || "embedded",
  });

  // 1. Load Data
  const version = await loadVersionForPdfSigning(versionRepository, documentVersionId, signaturesToEmbed);

  // 2. Load PDF
  let pdfDoc = await loadPdfDocForSigning(fileStorage, version, memoryContext, pdfStartMemory);

  // 3. Prepare + draw visual signatures.
  const signaturesToEmbedWithImages = await prepareSignaturesWithImages({ pdfDoc, signaturesToEmbed, logPrefix });
  logMemoryUsage(
    "pdf.sign.after-images",
    { ...memoryContext, embeddedSignatureCount: signaturesToEmbedWithImages.filter(Boolean).length },
    pdfStartMemory,
  );
  drawVisualSignatures(pdfDoc, signaturesToEmbedWithImages);

  // 4. Build audit data + generate audit trail (pre-signing).
  const buildAuditData = buildAuditDataFactory({
    version,
    pdfDoc,
    signaturesToEmbed,
    options,
    dataUriById: buildSignatureDataUriMap(signaturesToEmbedWithImages),
  });

  const audit = await prepareAuditTrailBeforeSigning(pdfDoc, options, buildAuditData);
  const accessCode = audit.accessCode;
  let auditTrailBuffer = audit.auditTrailBuffer;
  const auditMode = audit.auditMode;

  logMemoryUsage(
    "pdf.sign.after-audit",
    { ...memoryContext, auditTrailBytes: auditTrailBuffer?.length || 0, auditTrailMode: auditMode },
    pdfStartMemory,
  );

  // 5. Save visual + crypto signing.
  let signedPdfBuffer = await signPdfWithCertificate(pdfDoc, certPassword, memoryContext, pdfStartMemory);

  // 6. Audit trail separate dengan signedHash (kalau diminta).
  if (auditMode === "separate" && accessCode) {
    const signedHash = hasher.sha256Hex(signedPdfBuffer);
    const auditDataWithHash = buildAuditData({ signedHash, accessCode });
    const auditGenerator = new AuditTrailGenerator();
    auditTrailBuffer = await auditGenerator.generateSeparate(auditDataWithHash);
  }

  // 7. Hash + upload signed PDF.
  const signedFileHash = hasher.sha256Hex(signedPdfBuffer);

  const documentOwnerId = version.userId;
  const docTitle = version.document?.title || "document.pdf";
  const ext = path.extname(docTitle) || ".pdf";

  // Deterministic key (preferred) atau fallback acak. Worker job WAJIB
  // mengisi `storageKeys.signedPdfKey` agar retry bisa overwrite file
  // yang sama dan tidak membuat orphan baru saat DB commit gagal.
  const signedPath = storageKeys.signedPdfKey
    || `signed-documents/${documentOwnerId}/${crypto.randomBytes(16).toString("hex")}${ext}`;

  const finalUrl = await fileStorage.uploadFile(
    signedPath,
    signedPdfBuffer,
    "application/pdf",
  );

  // 8. Upload audit trail terpisah (best-effort).
  let auditTrailUrl = null;
  if (auditTrailBuffer) {
    auditTrailUrl = await uploader.upload(documentOwnerId, auditTrailBuffer, {
      storageKey: storageKeys.auditTrailKey,
    });
    auditTrailBuffer = null;
  }

  logMemoryUsage(
    "pdf.sign.after-upload",
    {
      ...memoryContext,
      signedBytes: signedPdfBuffer.length,
      auditTrailUrl: auditTrailUrl || null,
    },
    pdfStartMemory,
  );

  // Lepas referensi besar sebelum kembali — caller hanya butuh metadata.
  signedPdfBuffer = null;
  pdfDoc = null;
  signaturesToEmbedWithImages.length = 0;

  return {
    publicUrl: finalUrl,
    accessCode,
    signedFileHash,
    auditTrailUrl,
  };
}

export default { signPdfDocument };
