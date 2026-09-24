// File: infrastructure/pdf/PdfService.js

import crypto from "node:crypto";
import path from "node:path";

import DocumentError from "../../errors/DocumentError.js";
import SignatureError from "../../errors/SignatureError.js";
import CommonError from "../../errors/CommonError.js";
import { AuditTrailGenerator } from "./AuditTrailGenerator.js";
import { createAsyncLimiter } from "../../utils/asyncLimiter.js";
import { logMemoryUsage } from "../../utils/memoryLogger.js";
import { PdfManipulationService } from "./PdfManipulationService.js";
import { PdfCryptographicSigner } from "./PdfCryptographicSigner.js";

const PDF_SIGNING_CONCURRENCY = Number(process.env.PDF_SIGNING_CONCURRENCY || 1);
const limitPdfSigning = createAsyncLimiter(PDF_SIGNING_CONCURRENCY);

// Untuk testing — production tidak pakai
export function _resetP12Cache() {
  const signer = new PdfCryptographicSigner();
  signer.resetP12Cache();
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
    const manipulationService = new PdfManipulationService();
    const pdfDoc = await this._loadPdfDocument(manipulationService, version, documentVersionId, pdfStartMemory);

    // 3. Prepare + draw visual signatures.
    const signaturesToEmbedWithImages = await manipulationService.prepareSignaturesWithImages({ 
      pdfDoc, 
      signaturesToEmbed, 
      logPrefix: "[PdfService]" 
    });
    logMemoryUsage("pdf.sign.after-images", {
      documentVersionId,
      embeddedSignatureCount: signaturesToEmbedWithImages.filter(Boolean).length,
    }, pdfStartMemory);

    manipulationService.drawVisualSignatures(pdfDoc, signaturesToEmbedWithImages);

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
    const signer = new PdfCryptographicSigner();
    const signedPdfBuffer = await this._signPdfBuffer(manipulationService, signer, pdfDoc, certPassword, documentVersionId, pdfStartMemory);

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
   * Load versi dokumen (variant light) untuk signing.
   */
  async _loadPdfVersionForSigning(documentVersionId) {
    let version;
    try {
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
  async _loadPdfDocument(manipulationService, version, documentVersionId, pdfStartMemory) {
    let pdfBuffer = await this.fileStorage.downloadFileAsBuffer(version.url);
    logMemoryUsage("pdf.sign.after-download", {
      documentVersionId,
      documentId: version.document?.id || version.documentId,
      docTitle: version.document?.title,
      originalBytes: pdfBuffer.length,
    }, pdfStartMemory);

    let pdfDoc = await manipulationService.loadPdfDoc(pdfBuffer);
    pdfBuffer = null;
    return pdfDoc;
  }

  /**
   * @private
   * Build map id -> resolved data URI dari hasil visual embed.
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
   * Factory builder audit data.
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
   */
  async _prepareAuditTrailBeforeSigning(pdfDoc, options, buildAuditData) {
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

  /**
   * @private
   * Save visual PDF, tambah placeholder, lalu sign secara kriptografis.
   */
  async _signPdfBuffer(manipulationService, signer, pdfDoc, certPassword, documentVersionId, pdfStartMemory) {
    let pdfVisualBytes = await manipulationService.savePdfVisualBytes(pdfDoc);
    logMemoryUsage("pdf.sign.after-visual-save", {
      documentVersionId,
      visualBytes: pdfVisualBytes.length,
    }, pdfStartMemory);

    let pdfWithPlaceholder = manipulationService.addCryptographicPlaceholder(pdfVisualBytes);
    pdfVisualBytes = null;

    let signedPdfBuffer;
    const placeholderBytes = pdfWithPlaceholder.length;
    try {
      signedPdfBuffer = await signer.signPdf(pdfWithPlaceholder, certPassword);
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
   */
  async _generateSeparateAuditTrailAfterSigning(signedPdfBuffer, buildAuditData, accessCode) {
    const { Hasher } = await import("../hashing/Hasher.js");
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
    // [P1-05] Sanitize userId: path.basename() strips any directory
    // traversal components (../, ..\) defense-in-depth meskipun userId
    // berasal dari database dan bukan direct user input.
    const documentOwnerId = path.basename(String(version.userId));
    const ext = path.extname(version.document.title) || ".pdf";
    const uniqueName = `${crypto.randomBytes(16).toString("hex")}${ext}`;
    const signedPath = `signed-documents/${documentOwnerId}/${uniqueName}`;
    return this.fileStorage.uploadFile(signedPath, signedPdfBuffer, "application/pdf");
  }
}

export default PDFService;
