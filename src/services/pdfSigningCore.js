// File: services/pdfSigningCore.js

import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";

import DocumentError from "../errors/DocumentError.js";
import SignatureError from "../errors/SignatureError.js";
import CommonError from "../errors/CommonError.js";
import { AuditTrailGenerator } from "../infrastructure/pdf/AuditTrailGenerator.js";
import { AuditTrailUploader } from "../infrastructure/pdf/AuditTrailUploader.js";
import { Hasher } from "../infrastructure/hashing/Hasher.js";
import { logMemoryUsage } from "../utils/memoryLogger.js";
import { PdfManipulationService } from "../infrastructure/pdf/PdfManipulationService.js";
import { PdfCryptographicSigner } from "../infrastructure/pdf/PdfCryptographicSigner.js";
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
// ─── Helper: validasi dependency & cert ─────────────────────────────────
function assertPdfSigningDependencies({ versionRepository, fileStorage }) {
  if (!versionRepository) {
    throw CommonError.InternalServerError("pdfSigningCore: versionRepository wajib disediakan.");
  }
  if (!fileStorage) {
    throw CommonError.InternalServerError("pdfSigningCore: fileStorage wajib disediakan.");
  }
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
  const manipulationService = new PdfManipulationService();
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

  let pdfDoc = await manipulationService.loadPdfDoc(pdfBuffer);
  pdfBuffer = null;
  return pdfDoc;
}

// ─── Helper: signature image resolver ───────────────────────────────────
// Digantikan oleh PdfManipulationService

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
  const manipulationService = new PdfManipulationService();
  const signer = new PdfCryptographicSigner();

  let pdfVisualBytes = await manipulationService.savePdfVisualBytes(pdfDoc);
  logMemoryUsage(
    "pdf.sign.after-visual-save",
    { ...memoryContext, visualBytes: pdfVisualBytes.length },
    pdfStartMemory,
  );

  let pdfWithPlaceholder = manipulationService.addCryptographicPlaceholder(pdfVisualBytes);
  pdfVisualBytes = null;

  let signedPdfBuffer;
  try {
    signedPdfBuffer = await signer.signPdf(pdfWithPlaceholder, certPassword);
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
  const signer = new PdfCryptographicSigner();
  const certPassword = signer.getPdfSigningCertPassword();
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
  const manipulationService = new PdfManipulationService();
  const signaturesToEmbedWithImages = await manipulationService.prepareSignaturesWithImages({ pdfDoc, signaturesToEmbed, logPrefix });
  logMemoryUsage(
    "pdf.sign.after-images",
    { ...memoryContext, embeddedSignatureCount: signaturesToEmbedWithImages.filter(Boolean).length },
    pdfStartMemory,
  );
  manipulationService.drawVisualSignatures(pdfDoc, signaturesToEmbedWithImages);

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
