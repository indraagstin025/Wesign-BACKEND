import SignatureError from "../../errors/SignatureError.js";
import CommonError from "../../errors/CommonError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { Hasher } from "../../infrastructure/hashing/Hasher.js";
import { buildVerificationUrl } from "../../utils/urlHelper.js";
import { validateSignatureImageUrl } from "../../domain/SignatureValidator.js";
import { AuditTrailUploader } from "../../infrastructure/pdf/AuditTrailUploader.js";
import { metrics } from "../../lib/networkReliabilityMetrics.js";
import { DocumentSignatureJobUseCases } from "./DocumentSignatureJobUseCases.js";
import { invalidatePattern } from "../../lib/cache.js";


export class DocumentSignatureUseCases {
  constructor({
    signatureRepository,
    documentRepository,
    versionRepository,
    pdfService,
    auditService,
    userService,
    fileStorage,
    hasher = new Hasher(),
    signingJobService = null,
  } = {}) {
    this.signatureRepository = signatureRepository;
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.pdfService = pdfService;
    this.auditService = auditService;
    this.userService = userService;
    this.fileStorage = fileStorage;
    this.hasher = hasher;
    this.signingJobService = signingJobService;

    this.jobUseCases = new DocumentSignatureJobUseCases({
      signingJobService,
      signatureRepository,
    });
  }

  _validateSignatureImageUrl(url) {
    return validateSignatureImageUrl(url, { allowHttps: true });
  }

  async addPersonalSignature(userId, documentVersionId, signatures, auditData, options, req = null, extras = {}) {
    this._validatePersonalSignatureImages(signatures);

    const { user, documentVersion, document } = await this._loadPersonalSigningContext(userId, documentVersionId);

    if (document.status === "completed") {
      return this._buildAlreadyCompletedPersonalResponse(document, documentVersion);
    }

    await this._assertPersonalVersionLimit(documentVersion);

    const wantsJob = extras.signingMode
      ? extras.signingMode === "job"
      : this.jobUseCases._shouldEnqueueJob();

    if (wantsJob) {
      const existingJobResponse = await this.jobUseCases.resolveExistingPersonalSigningJob({
        userId,
        document,
        documentVersionId,
        signatures,
        options,
        idempotencyKey: extras.idempotencyKey,
      });
      if (existingJobResponse) return existingJobResponse;
    }

    const signatureDataArray = this._buildPersonalSignatureRows(signatures, documentVersionId, userId, auditData);
    const createdSignatures = await this.signatureRepository.createMany(signatureDataArray);
    const firstSignatureId = createdSignatures[0].id;

    const verificationUrl = buildVerificationUrl(firstSignatureId);

    const signaturesForPdf = this._buildPersonalSignaturesForPdf(signatures, createdSignatures, user, auditData);

    if (wantsJob) {
      const jobResp = await this.jobUseCases.enqueuePersonalSigningJob({
        userId,
        document,
        documentVersion,
        signaturesForPdf,
        firstSignatureId,
        verificationUrl,
        options,
        idempotencyKey: extras.idempotencyKey || null,
      });

      if (jobResp.reused) {
        await this.jobUseCases.cleanupPersonalSignatureRowsAfterJobRace(createdSignatures);
      }
      return jobResp;
    }

    return this._executePersonalSigningSync({
      userId,
      documentVersionId,
      documentVersion,
      signaturesForPdf,
      firstSignatureId,
      createdSignatures,
      verificationUrl,
      options,
      req,
    });
  }

  _validatePersonalSignatureImages(signatures) {
    for (const sig of signatures) {
      this._validateSignatureImageUrl(sig.signatureImageUrl);
    }
  }

  async _loadPersonalSigningContext(userId, documentVersionId) {
    const user = await this.userService.findById(userId);
    if (!user) {
      throw CommonError.NotFound("User tidak ditemukan.");
    }

    const documentVersion = await this.versionRepository.findById(documentVersionId);
    if (!documentVersion) {
      throw SignatureError.NotFound("Versi dokumen tidak ditemukan.");
    }

    const document = documentVersion.document;
    if (!document || String(document.userId) !== String(userId)) {
      throw SignatureError.Unauthorized("Anda tidak memiliki izin untuk menandatangani dokumen ini.");
    }

    return { user, documentVersion, document };
  }

  async _buildAlreadyCompletedPersonalResponse(document, documentVersion) {
    const finalVersion = document.currentVersionId
      ? await this.versionRepository.findMetadataById(document.currentVersionId)
      : null;
    const finalUrl = document.signedFileUrl || finalVersion?.url || null;
    const accessCode = await this.signatureRepository.findFinalAccessCodeByDocumentId?.(document.id);

    console.info(`[DocumentSignatureUseCases] Personal signing retry resolved as already completed: document=${document.id}`);
    metrics.incr("personal_sign.already_completed", { documentId: document.id });

    return {
      versionId: finalVersion?.id || document.currentVersionId || documentVersion.id,
      url: finalUrl,
      accessCode: accessCode || null,
      auditTrailUrl: finalVersion?.auditTrailUrl || null,
      alreadySigned: true,
    };
  }

  async _assertPersonalVersionLimit(documentVersion) {
    const versionLimit = DOCUMENT_LIMITS.MAX_VERSION_LIMIT;
    const currentVersionCount = await this.versionRepository.countByDocumentId(documentVersion.documentId);
    if (currentVersionCount >= versionLimit) {
      throw CommonError.BadRequest(`Batas revisi dokumen tercapai (${versionLimit}).`);
    }
  }

  _buildPersonalSignatureRows(signatures, documentVersionId, userId, auditData) {
    return signatures.map((sig) => ({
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
      consentText: "Saya menyetujui dokumen ini secara elektronik dan mengikat secara hukum.",
      consentTimestamp: new Date(),
      ipAddress: auditData.ipAddress,
      userAgent: auditData.userAgent,
    }));
  }

  _buildPersonalSignaturesForPdf(signatures, createdSignatures, user, auditData) {
    return signatures.map((sig, index) => ({
      ...sig,
      id: createdSignatures[index].id,
      signerName: user.name,
      signerEmail: user.email,
      ipAddress: auditData.ipAddress,
      signedAt: new Date(),
    }));
  }

  async _executePersonalSigningSync({
    userId,
    documentVersionId,
    documentVersion,
    signaturesForPdf,
    firstSignatureId,
    createdSignatures,
    verificationUrl,
    options,
    req,
  }) {
    let signedFileBuffer, publicUrl, accessCode, auditTrailBuffer;
    try {
      ({ signedFileBuffer, publicUrl, accessCode, auditTrailBuffer } = await this.pdfService.generateSignedPdf(
        documentVersionId,
        signaturesForPdf,
        { displayQrCode: options.displayQrCode, verificationUrl, auditTrailMode: options.auditTrailMode || "embedded" }
      ));
    } catch (pdfErr) {
      const createdIds = createdSignatures.map((s) => s.id);
      try {
        await this.signatureRepository.deleteManyByIds(createdIds);
      } catch (cleanupErr) {
        console.warn("[DocumentSignatureUseCases] Gagal rollback signatures:", cleanupErr.message);
      }
      throw pdfErr;
    }

    if (accessCode) {
      await this.signatureRepository.update(firstSignatureId, { accessCode });
    }

    const signedFileHash = this.hasher.sha256Hex(signedFileBuffer);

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

    try {
      await invalidatePattern(`docs:list:${userId}:*`);
    } catch (cacheErr) {
      console.warn(`[DocumentSignatureUseCases] Gagal membatalkan cache list dokumen untuk user ${userId}:`, cacheErr.message);
    }

    return {
      versionId: newVersion.id,
      url: publicUrl,
      accessCode,
      auditTrailUrl,
      mode: "sync",
    };
  }
}

export default DocumentSignatureUseCases;
