import crypto from "crypto";
import SignatureError from "../errors/SignatureError.js";
import CommonError from "../errors/CommonError.js";

/**
 * @file signatureService.js
 * @description Service untuk membubuhkan tanda tangan ke PDF (Personal Signing).
 */
export class SignatureService {
  /**
   * @param {Object} signatureRepository
   * @param {Object} documentRepository
   * @param {Object} versionRepository
   * @param {Object} pdfService
   * @param {Object} auditService
   * @param {Object} userService
   */
  constructor(signatureRepository, documentRepository, versionRepository, pdfService, auditService, userService) {
    this.signatureRepository = signatureRepository;
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.pdfService = pdfService;
    this.auditService = auditService;
    this.userService = userService;
  }

  /**
   * Tanda tangani dokumen (Personal / Mandiri).
   */
  async addPersonalSignature(userId, documentVersionId, signatures, auditData, options, req = null) {
    const user = await this.userService.findById(userId);
    if (!user) {
      throw CommonError.NotFound("User tidak ditemukan.");
    }

    const versionLimit = 20;
    const documentVersion = await this.versionRepository.findById(documentVersionId);
    if (!documentVersion) {
      throw SignatureError.NotFound("Versi dokumen tidak ditemukan.");
    }

    // ✅ Security: Verifikasi kepemilikan dokumen
    const document = documentVersion.document;
    if (!document || String(document.userId) !== String(userId)) {
      throw CommonError.Forbidden("Anda tidak memiliki izin untuk menandatangani dokumen ini.");
    }

    const currentVersionCount = await this.versionRepository.countByDocumentId(documentVersion.documentId);
    if (currentVersionCount >= versionLimit) {
      throw SignatureError.BadRequest(`Batas revisi dokumen tercapai (${versionLimit}).`);
    }

    const signaturePromises = signatures.map((sig) =>
      this.signatureRepository.create({
        documentVersionId,
        userId,
        signatureImageUrl: sig.signatureImageUrl,
        pageNumber: sig.pageNumber,
        positionX: sig.positionX,
        positionY: sig.positionY,
        width: sig.width,
        height: sig.height,
        method: sig.method || 'canvas',
        ipAddress: auditData.ipAddress,
        userAgent: auditData.userAgent,
      })
    );

    const createdSignatures = await Promise.all(signaturePromises);
    const firstSignatureId = createdSignatures[0].id;

    const base = (process.env.VERIFICATION_URL || "http://localhost:5173").replace(/\/$/, "");
    const verificationUrl = `${base}/verify/${firstSignatureId}`;

    const signaturesForPdf = signatures.map((sig, index) => ({
      ...sig,
      id: createdSignatures[index].id,
      signerName: user.name,
      signerEmail: user.email,
      ipAddress: auditData.ipAddress,
      signedAt: new Date(),
    }));

    const { signedFileBuffer, publicUrl, accessCode } = await this.pdfService.generateSignedPdf(documentVersionId, signaturesForPdf, {
      displayQrCode: options.displayQrCode,
      verificationUrl,
    });

    if (accessCode) {
      await this.signatureRepository.update(firstSignatureId, { accessCode });
    }

    const signedFileHash = crypto.createHash("sha256").update(signedFileBuffer).digest("hex");

    const newVersion = await this.versionRepository.create({
      documentId: documentVersion.documentId,
      userId,
      url: publicUrl,
      hash: signedFileHash,
      signedFileHash,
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
    };
  }
}
