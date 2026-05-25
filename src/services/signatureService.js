import SignatureError from "../errors/SignatureError.js";
import CommonError from "../errors/CommonError.js";
import crypto from "crypto";
import { DOCUMENT_LIMITS } from "../config/constants.js";
import { Hasher } from "../infrastructure/hashing/Hasher.js";
import { buildVerificationUrl } from "../utils/urlHelper.js";
import { validateSignatureImageUrl } from "../domain/SignatureValidator.js";
import { AuditTrailUploader } from "../infrastructure/pdf/AuditTrailUploader.js";
import { metrics } from "../lib/networkReliabilityMetrics.js";

/**
 * @file signatureService.js
 * @description Service untuk membubuhkan tanda tangan ke PDF (Personal Signing).
 */
export class SignatureService {
  /**
   * [SQ-1] Object DI — konsisten dengan PackageUseCases, DocumentUseCases, dll.
   */
  constructor({
    signatureRepository,
    documentRepository,
    versionRepository,
    pdfService,
    auditService,
    userService,
    fileStorage,
    hasher = new Hasher(),
  } = {}) {
    this.signatureRepository = signatureRepository;
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.pdfService = pdfService;
    this.auditService = auditService;
    this.userService = userService;
    this.fileStorage = fileStorage;
    this.hasher = hasher;
  }

  /**
   * [SS-1, L-1] Validasi signatureImageUrl — delegasi ke helper terpusat.
   * @private
   */
  _validateSignatureImageUrl(url) {
    return validateSignatureImageUrl(url, { allowHttps: true });
  }

  /**
   * Tanda tangani dokumen (Personal / Mandiri).
   */
  async addPersonalSignature(userId, documentVersionId, signatures, auditData, options, req = null) {
    // [SS-1] Validasi semua signatureImageUrl sebelum proses
    for (const sig of signatures) {
      this._validateSignatureImageUrl(sig.signatureImageUrl);
    }

    const user = await this.userService.findById(userId);
    if (!user) {
      throw CommonError.NotFound("User tidak ditemukan.");
    }

    // [SS-2] Pakai konstanta, bukan hardcoded magic number
    const versionLimit = DOCUMENT_LIMITS.MAX_VERSION_LIMIT;
    const documentVersion = await this.versionRepository.findById(documentVersionId);
    if (!documentVersion) {
      throw SignatureError.NotFound("Versi dokumen tidak ditemukan.");
    }

    // Security: Verifikasi kepemilikan dokumen
    const document = documentVersion.document;
    if (!document || String(document.userId) !== String(userId)) {
      throw CommonError.Forbidden("Anda tidak memiliki izin untuk menandatangani dokumen ini.");
    }

    if (document.status === "completed") {
      const finalVersion = document.currentVersionId
        ? await this.versionRepository.findMetadataById(document.currentVersionId)
        : null;
      const finalUrl = document.signedFileUrl || finalVersion?.url || null;
      const accessCode = await this.signatureRepository.findFinalAccessCodeByDocumentId?.(document.id);

      console.info(`[signatureService] Personal signing retry resolved as already completed: document=${document.id}`);
      metrics.incr("personal_sign.already_completed", { documentId: document.id });

      return {
        versionId: finalVersion?.id || document.currentVersionId || documentVersion.id,
        url: finalUrl,
        accessCode: accessCode || null,
        auditTrailUrl: finalVersion?.auditTrailUrl || null,
        alreadySigned: true,
      };
    }

    const currentVersionCount = await this.versionRepository.countByDocumentId(documentVersion.documentId);
    if (currentVersionCount >= versionLimit) {
      throw SignatureError.BadRequest(`Batas revisi dokumen tercapai (${versionLimit}).`);
    }

    // [SP-1] Batch create signatures — 1 round-trip instead of N
    const signatureDataArray = signatures.map((sig) => ({
      documentVersionId,
      userId,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber,
      positionX: sig.positionX,
      positionY: sig.positionY,
      width: sig.width,
      height: sig.height,
      method: sig.method || "canvas",
      category: sig.category || "signing",
      metadata: sig.metadata || null,
      ipAddress: auditData.ipAddress,
      userAgent: auditData.userAgent,
    }));

    const createdSignatures = await this.signatureRepository.createMany(signatureDataArray);
    const firstSignatureId = createdSignatures[0].id;

    // [L-3] Pakai helper terpusat
    const verificationUrl = buildVerificationUrl(firstSignatureId);

    const signaturesForPdf = signatures.map((sig, index) => ({
      ...sig,
      id: createdSignatures[index].id,
      signerName: user.name,
      signerEmail: user.email,
      ipAddress: auditData.ipAddress,
      signedAt: new Date(),
    }));

    // [SB-1] Jika PDF generation gagal, cleanup signatures yang sudah dibuat
    let signedFileBuffer, publicUrl, accessCode, auditTrailBuffer;
    try {
      ({ signedFileBuffer, publicUrl, accessCode, auditTrailBuffer } = await this.pdfService.generateSignedPdf(
        documentVersionId,
        signaturesForPdf,
        { displayQrCode: options.displayQrCode, verificationUrl, auditTrailMode: options.auditTrailMode || "embedded" }
      ));
    } catch (pdfErr) {
      // Rollback: hapus signatures orphan
      const createdIds = createdSignatures.map((s) => s.id);
      try {
        await this.signatureRepository.deleteManyByIds(createdIds);
      } catch (cleanupErr) {
        console.warn("[signatureService] Gagal rollback signatures:", cleanupErr.message);
      }
      throw pdfErr;
    }

    if (accessCode) {
      await this.signatureRepository.update(firstSignatureId, { accessCode });
    }

    const signedFileHash = this.hasher.sha256Hex(signedFileBuffer);

    // [L-2] BE-AT-2: Upload audit trail terpisah via helper terpusat.
    const auditUploader = new AuditTrailUploader(this.fileStorage);
    const auditTrailUrl = await auditUploader.upload(userId, auditTrailBuffer);

    const newVersion = await this.versionRepository.create({
      documentId: documentVersion.documentId,
      userId,
      url: publicUrl,
      hash: signedFileHash,
      signedFileHash,
      auditTrailUrl,
    });

    await this.documentRepository.update(documentVersion.documentId, {
      currentVersionId: newVersion.id,
      status: "completed",
      signedFileUrl: publicUrl,
    });

    if (this.auditService) {
      await this.auditService.log("SIGN_DOCUMENT_PERSONAL", userId, documentVersion.documentId, "Membubuhkan tanda tangan mandiri.", req);
    }

    return {
      versionId: newVersion.id,
      url: publicUrl,
      accessCode,
      auditTrailUrl,
    };
  }
}
