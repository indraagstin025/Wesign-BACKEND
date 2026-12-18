import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { PERSONAL_SIGN_CONSENT_TEXT } from "../../config/documentConstants.js";
import { buildVerificationUrl } from "../../utils/urlHelper.js";
import { AuditTrailUploader } from "../../infrastructure/pdf/AuditTrailUploader.js";
import { logMemoryUsage } from "../../utils/memoryLogger.js";
import logger from "../../utils/logger.js";

/**
 * Signing-related use cases for packages.
 * Handles signPackage (dual-path: sync + job), _executePackageSigningSync, _signSinglePackageItem.
 */
export class PackageSigningUseCases {
  /**
   * @param {object} deps
   * @param {object} deps.packageRepository
   * @param {object} deps.versionRepository
   * @param {object} deps.pdfService
   * @param {object} deps.auditService
   * @param {object} deps.userService
   * @param {object} deps.fileStorage
   * @param {object} deps.hasher
   * @param {object} deps.signingJobUseCases - PackageSigningJobUseCases instance
   * @param {function} deps.invalidatePkgsListCache
   * @param {function} deps.invalidateDocsListCacheForUser
   * @param {function} deps.getPackageDetails
   */
  constructor({
    packageRepository,
    versionRepository,
    pdfService,
    auditService,
    userService,
    fileStorage,
    hasher,
    signingJobUseCases = null,
    invalidatePkgsListCache,
    invalidateDocsListCacheForUser,
    getPackageDetails,
  } = {}) {
    if (!packageRepository || !versionRepository || !pdfService || !auditService || !userService || !hasher) {
      throw CommonError.InternalServerError("PackageSigningUseCases: semua dependency wajib diberikan.");
    }

    this.packageRepository = packageRepository;
    this.versionRepository = versionRepository;
    this.pdfService = pdfService;
    this.auditService = auditService;
    this.userService = userService;
    this.fileStorage = fileStorage;
    this.hasher = hasher;
    this.signingJobUseCases = signingJobUseCases;
    this._invalidatePkgsListCache = invalidatePkgsListCache;
    this._invalidateDocsListCacheForUser = invalidateDocsListCacheForUser;
    this._getPackageDetails = getPackageDetails;
  }

  /**
   * Menandatangani seluruh dokumen dalam sebuah paket (Bulk Signing).
   *
   * Phase 4 dual-path:
   *   - SIGNING_JOB_ENABLED=false: flow lama sync — burn PDF langsung di request path.
   *   - SIGNING_JOB_ENABLED=true: pre-create signature row per item lalu
   *     enqueue SigningJob package; worker yang melakukan signing per item.
   */
  async signPackage(packageId, userId, signaturesPayload, userIpAddress, req = null, auditTrailMode = "embedded", extras = {}) {
    const signStartMemory = logMemoryUsage("package.sign.start", {
      packageId,
      userId,
      signatureCount: signaturesPayload?.length || 0,
      auditTrailMode,
    });

    const pkg = await this._getPackageDetails(packageId, userId);
    if (pkg.status === "completed") {
      return this.signingJobUseCases.buildAlreadyCompletedPackageResponse(packageId, pkg);
    }

    // Audit-PackageSignature K-01: Validasi ulang kepemilikan & scope setiap dokumen dalam paket
    this._assertPackageDocumentsSignableByUser(pkg, userId);

    // ── Phase 4 dual-path: idempotent shortcut FIRST ─────────────────
    const wantsJob = extras.signingMode
      ? extras.signingMode === "job"
      : this.signingJobUseCases.shouldEnqueueJob();

    if (wantsJob) {
      const existingJobResponse = await this.signingJobUseCases.resolveExistingPackageSigningJob({
        userId,
        packageId,
        idempotencyKey: extras.idempotencyKey,
      });
      if (existingJobResponse) {
        logMemoryUsage("package.sign.end.reused", {
          packageId,
          userId,
          jobId: existingJobResponse.jobId,
        }, signStartMemory);
        return existingJobResponse;
      }
    }

    // Izinkan retry jika status partial_failure.
    await this.signingJobUseCases.cleanupPartialFailurePackageSignatures(pkg);
    const user = await this.userService.findById(userId);
    if (!user) throw CommonError.NotFound("User tidak ditemukan.");

    const userAgent = extras.userAgent || req?.headers?.["user-agent"] || null;

    if (wantsJob) {
      const jobResp = await this.signingJobUseCases.enqueuePackageSigningJob({
        pkg,
        userId,
        user,
        signaturesPayload,
        userIpAddress,
        userAgent,
        auditTrailMode,
        idempotencyKey: extras.idempotencyKey || null,
        invalidatePkgsListCache: this._invalidatePkgsListCache,
      });
      logMemoryUsage("package.sign.end.enqueue", {
        packageId,
        userId,
        jobId: jobResp.jobId,
        itemCount: pkg.documents.length,
      }, signStartMemory);
      return jobResp;
    }

    // ── Sync legacy path ──────────────────────────────────────────────
    return this._executePackageSigningSync({
      pkg,
      packageId,
      userId,
      user,
      signaturesPayload,
      userIpAddress,
      userAgent,
      auditTrailMode,
      req,
      signStartMemory,
    });
  }

  /**
   * Audit-PackageSignature K-01: Pastikan seluruh dokumen di dalam paket
   * masih dimiliki oleh penanda tangan, bukan dokumen grup, dan belum di-soft-delete.
   */
  _assertPackageDocumentsSignableByUser(pkg, userId) {
    for (const packageDoc of pkg.documents || []) {
      const doc = packageDoc.docVersion?.document;
      if (!doc) continue;

      if (doc.deletedAt) {
        throw CommonError.BadRequest(
          `Dokumen '${doc.title || doc.id}' telah dihapus dan tidak dapat ditandatangani.`
        );
      }
      if (doc.groupId !== null && doc.groupId !== undefined) {
        throw CommonError.Forbidden(
          `Dokumen grup '${doc.title || doc.id}' tidak dapat ditandatangani melalui paket.`
        );
      }
      if (doc.userId !== undefined && String(doc.userId) !== String(userId)) {
        throw CommonError.Forbidden(
          `Anda tidak memiliki kepemilikan atas dokumen '${doc.title || doc.id}' di dalam paket.`
        );
      }
    }
  }

  /**
   * Sync legacy path (flow lama).
   */
  async _executePackageSigningSync({
    pkg,
    packageId,
    userId,
    user,
    signaturesPayload,
    userIpAddress,
    userAgent = null,
    auditTrailMode,
    req,
    signStartMemory,
  }) {
    const results = { success: [], failed: [] };
    const versionLimit = DOCUMENT_LIMITS.MAX_VERSION_LIMIT;
    const signedAt = new Date();

    for (const packageDoc of pkg.documents) {
      const originalDocId = packageDoc.docVersion.document.id;
      const docTitle = packageDoc.docVersion.document.title;

      try {
        if (packageDoc.docVersion.document.status === "completed") {
          results.success.push(originalDocId);
          logMemoryUsage("package.sign.item.skip-completed", {
            packageId,
            documentId: originalDocId,
            docTitle,
          }, signStartMemory);
          continue;
        }

        const currentVersionCount = await this.versionRepository.countByDocumentId(originalDocId);
        if (currentVersionCount >= versionLimit) {
          throw DocumentError.RevisionLimitReached(`Batas revisi "${docTitle}" tercapai.`);
        }

        const signaturesForThisDoc = signaturesPayload.filter((sig) => sig.packageDocId === packageDoc.id);
        if (signaturesForThisDoc.length === 0) throw new Error("Konfigurasi tanda tangan tidak ditemukan.");

        await this._signSinglePackageItem(
          userId,
          user,
          packageDoc,
          signaturesForThisDoc,
          userIpAddress,
          signedAt,
          auditTrailMode,
          userAgent
        );

        results.success.push(originalDocId);
      } catch (error) {
        logger.error(`[PackageSigning] Failed signing: ${docTitle}: ${error.message}`);
        results.failed.push({ documentId: originalDocId, error: error.message });
      }
    }

    const status = results.failed.length === 0 ? "completed" : "partial_failure";
    await this.packageRepository.updatePackageStatus(packageId, status);

    if (this.auditService) {
      await this.auditService.log("SIGN_PACKAGE", userId, packageId, "Menandatangani paket dokumen secara bulk.", req);
    }

    await Promise.all([
      this._invalidatePkgsListCache(userId),
      this._invalidateDocsListCacheForUser(userId),
    ]);

    const response = { packageId, status, ...results, mode: "sync" };
    logMemoryUsage("package.sign.end", {
      packageId,
      userId,
      status,
      successCount: results.success.length,
      failedCount: results.failed.length,
    }, signStartMemory);

    return response;
  }

  /**
   * Helper internal untuk memproses signing satu dokumen di dalam paket.
   */
  async _signSinglePackageItem(userId, user, packageDoc, signaturesForThisDoc, userIpAddress, signedAt, auditTrailMode, userAgent = null) {
    const originalDocId = packageDoc.docVersion.document.id;
    const originalVersionId = packageDoc.docVersion.id;
    const packageId = packageDoc.packageId;
    const docTitle = packageDoc.docVersion.document.title;
    const itemStartMemory = logMemoryUsage("package.sign.item.start", {
      packageId,
      documentId: originalDocId,
      versionId: originalVersionId,
      docTitle,
      signatureCount: signaturesForThisDoc.length,
      auditTrailMode,
    });

    const consentTimestamp = signedAt || new Date();
    const signaturesToCreate = signaturesForThisDoc.map((sig) => ({
      packageDocumentId: packageDoc.id,
      signerId: userId,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber, positionX: sig.positionX, positionY: sig.positionY,
      width: sig.width, height: sig.height,
      method: sig.method || 'canvas',
      category: sig.category || 'signing',
      metadata: sig.metadata || undefined,
      consentText: PERSONAL_SIGN_CONSENT_TEXT,
      consentTimestamp,
      ipAddress: userIpAddress,
      userAgent,
    }));

    const createdSignatures = await this.signingJobUseCases.createPackageSignaturesOrThrow(signaturesToCreate, docTitle);
    const firstSignatureId = createdSignatures[0].id;
    const createdSignatureIds = createdSignatures.map(s => s.id);

    try {
      const verificationUrl = buildVerificationUrl(firstSignatureId);
      const displayQrCode = signaturesForThisDoc[0].displayQrCode ?? true;

      const signaturesForPdf = signaturesForThisDoc.map((sig, index) => ({
        ...sig,
        id: createdSignatures[index].id,
        signerName: user.name,
        signerEmail: user.email,
        signerPhone: user.phoneNumber || null,
        ipAddress: userIpAddress,
        userAgent,
        consentText: PERSONAL_SIGN_CONSENT_TEXT,
        consentTimestamp,
        signedAt: signedAt,
      }));

      let signedFileBuffer = null;
      let publicUrl = null;
      let accessCode = null;
      let auditTrailBuffer = null;

      try {
        const generatedPdf = await this.pdfService.generateSignedPdf(
          originalVersionId,
          signaturesForPdf,
          { displayQrCode, verificationUrl, auditTrailMode: auditTrailMode || "embedded" }
        );
        signedFileBuffer = generatedPdf.signedFileBuffer;
        publicUrl = generatedPdf.publicUrl;
        accessCode = generatedPdf.accessCode;
        auditTrailBuffer = generatedPdf.auditTrailBuffer;

        logMemoryUsage("package.sign.item.after-pdf", {
          packageId,
          documentId: originalDocId,
          signedBytes: signedFileBuffer?.length || 0,
          auditTrailBytes: auditTrailBuffer?.length || 0,
        }, itemStartMemory);

        if (accessCode) {
          await this.packageRepository.updateSignature(firstSignatureId, { accessCode });
        }

        const hash = this.hasher.sha256Hex(signedFileBuffer);

        const auditUploader = new AuditTrailUploader(this.fileStorage);
        const auditTrailUrl = await auditUploader.upload(userId, auditTrailBuffer);

        await this.packageRepository.finalizePackageItemDb({
          packageId,
          documentId: originalDocId,
          oldVersionId: originalVersionId,
          packageDocumentId: packageDoc.id,
          newVersionData: {
            userId,
            url: publicUrl,
            hash,
            signedFileHash: hash,
            auditTrailUrl,
          },
          signedFileUrl: publicUrl,
          accessCode,
          signatureIds: createdSignatureIds,
        });

        const result = { publicUrl, accessCode };
        logMemoryUsage("package.sign.item.end", {
          packageId,
          documentId: originalDocId,
          signedBytes: signedFileBuffer?.length || 0,
          auditTrailBytes: auditTrailBuffer?.length || 0,
        }, itemStartMemory);

        return result;
      } finally {
        signedFileBuffer = null;
        auditTrailBuffer = null;
        signaturesForPdf.length = 0;
      }
    } catch (err) {
      logger.warn(`[PackageSigning] Rollback signatures for doc ${originalDocId}: ${err.message}`);
      await this.packageRepository.deleteSignaturesByIds(createdSignatureIds).catch(() => { });
      logMemoryUsage("package.sign.item.failed", {
        packageId,
        documentId: originalDocId,
        reason: err.message,
      }, itemStartMemory);
      throw err;
    }
  }
}
