import SignatureError from "../../errors/SignatureError.js";
import CommonError from "../../errors/CommonError.js";
import { DOCUMENT_LIMITS, DOCUMENT_TYPES } from "../../config/constants.js";
import {
  DocumentStatus,
  AuditAction,
  SignatureMethod,
  SignatureCategory,
  PERSONAL_SIGN_CONSENT_TEXT,
} from "../../config/documentConstants.js";
import { Hasher } from "../../infrastructure/hashing/Hasher.js";
import { buildVerificationUrl } from "../../utils/urlHelper.js";
import { validateSignatureImageUrl } from "../../domain/SignatureValidator.js";
import { AuditTrailUploader } from "../../infrastructure/pdf/AuditTrailUploader.js";
import { StorageCleaner } from "../../infrastructure/storage/StorageCleaner.js";
import { metrics } from "../../lib/networkReliabilityMetrics.js";
import { DocumentSignatureJobUseCases } from "./DocumentSignatureJobUseCases.js";
import { invalidatePattern } from "../../lib/cache.js";
import { docsListInvalidationPattern } from "../../utils/cacheKeys.js";
import { mapCreatedSignaturesForPdf } from "../../utils/signatureMapper.js";
import { isSameId } from "../../utils/idUtils.js";
import logger from "../../utils/logger.js";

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
    auditTrailUploader = null,
    storageCleaner = null,
  } = {}) {
    // ─── N-04: Validasi dependency wajib (fail loud di constructor) ─────────
    const required = {
      signatureRepository,
      documentRepository,
      versionRepository,
      pdfService,
      userService,
      fileStorage,
    };
    for (const [name, value] of Object.entries(required)) {
      if (!value) {
        throw CommonError.InternalServerError(
          `[DocumentSignatureUseCases] Dependency '${name}' wajib di-inject.`
        );
      }
    }

    this.signatureRepository = signatureRepository;
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.pdfService = pdfService;
    this.auditService = auditService;
    this.userService = userService;
    this.fileStorage = fileStorage;
    this.hasher = hasher;
    this.signingJobService = signingJobService;

    // N-04: AuditTrailUploader di-inject via constructor, TIDAK ada fallback di method.
    this.auditTrailUploader = auditTrailUploader || new AuditTrailUploader(fileStorage);
    if (!this.auditTrailUploader || typeof this.auditTrailUploader.upload !== "function") {
      throw CommonError.InternalServerError(
        "[DocumentSignatureUseCases] auditTrailUploader tidak valid. " +
        "Pastikan instance memiliki method 'upload'."
      );
    }

    // N-09: StorageCleaner untuk cleanup file yang konsisten dengan DocumentUseCases.
    this.storageCleaner = storageCleaner || new StorageCleaner({ fileStorage });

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

    // D-16: DocumentStatus enum
    if (document.status === DocumentStatus.COMPLETED) {
      return this._buildAlreadyCompletedPersonalResponse(document, documentVersion);
    }

    await this._assertPersonalVersionLimit(documentVersion);

    // D-11: Gunakan method publik shouldEnqueueJob (bukan _shouldEnqueueJob)
    const wantsJob = extras.signingMode
      ? extras.signingMode === "job"
      : this.jobUseCases.shouldEnqueueJob();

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

    // D-16: Satu timestamp sekarang (now) untuk consent & signedAt
    const now = new Date();

    const signatureDataArray = this._buildPersonalSignatureRows(
      signatures,
      documentVersionId,
      userId,
      auditData,
      now,
    );
    const createdSignatures = await this.signatureRepository.createMany(signatureDataArray);
    const firstSignatureId = createdSignatures[0].id;

    const verificationUrl = buildVerificationUrl(firstSignatureId);

    // D-09: Mapping deterministik via signatureMapper (rollback jika gagal agar tidak meninggalkan orphan row)
    let signaturesForPdf;
    try {
      signaturesForPdf = this._buildPersonalSignaturesForPdf(
        signatures,
        createdSignatures,
        user,
        auditData,
        now,
      );
    } catch (mapErr) {
      await this._rollbackSignatures(createdSignatures, "signature_mapping_failed");
      throw mapErr;
    }

    if (wantsJob) {
      // D-03: Cleanup signature jika enqueue throw atau job reused
      try {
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
      } catch (enqueueErr) {
        await this._rollbackSignatures(createdSignatures, "enqueue_failed");
        throw enqueueErr;
      }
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
    if (!document || document.deletedAt) {
      throw SignatureError.NotFound("Dokumen tidak ditemukan.");
    }

    // D-06: isSameId untuk konsistensi perbandingan ID
    if (!isSameId(document.userId, userId)) {
      throw SignatureError.Unauthorized("Anda tidak memiliki izin untuk menandatangani dokumen ini.");
    }

    // Audit-Signature K-01: Endpoint personal tidak boleh mem-bypass workflow grup/paket
    if (document.groupId !== null && document.groupId !== undefined) {
      throw CommonError.BadRequest(
        "Dokumen grup hanya dapat ditandatangani melalui alur tanda tangan grup."
      );
    }
    if (document.type === DOCUMENT_TYPES.PACKAGE_ITEM) {
      throw CommonError.BadRequest(
        "Dokumen paket hanya dapat ditandatangani melalui alur tanda tangan paket."
      );
    }

    // Audit-Signature H-01: Cegah penandatanganan pada versi lama yang bukan versi aktif
    if (
      document.status !== DocumentStatus.COMPLETED &&
      document.currentVersionId &&
      !isSameId(document.currentVersionId, documentVersion.id)
    ) {
      throw CommonError.Conflict(
        "Versi dokumen ini bukan versi aktif. Muat ulang dokumen sebelum menandatangani."
      );
    }

    return { user, documentVersion, document };
  }

  async _buildAlreadyCompletedPersonalResponse(document, documentVersion) {
    const finalVersion = document.currentVersionId
      ? await this.versionRepository.findMetadataById(document.currentVersionId)
      : null;
    const finalUrl = document.signedFileUrl || finalVersion?.url || null;
    const accessCode = await this.signatureRepository.findFinalAccessCodeByDocumentId?.(document.id);

    logger.info(
      `[DocumentSignatureUseCases] Personal signing retry resolved as already completed: document=${document.id}`
    );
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

  _buildPersonalSignatureRows(signatures, documentVersionId, userId, auditData, now = new Date()) {
    return signatures.map((sig) => ({
      documentVersionId,
      userId,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber,
      positionX: sig.positionX,
      positionY: sig.positionY,
      width: sig.width,
      height: sig.height,
      method: sig.method || SignatureMethod.CANVAS,
      category: sig.category || SignatureCategory.SIGNING,
      metadata: sig.metadata || null,
      consentText: PERSONAL_SIGN_CONSENT_TEXT,
      consentTimestamp: now,
      ipAddress: auditData.ipAddress,
      userAgent: auditData.userAgent,
    }));
  }

  _buildPersonalSignaturesForPdf(signatures, createdSignatures, user, auditData, now = new Date()) {
    // D-09: Deterministic mapping — tidak bergantung pada urutan createMany
    return mapCreatedSignaturesForPdf(signatures, createdSignatures, {
      user,
      auditData: {
        ...auditData,
        consentText: auditData?.consentText || PERSONAL_SIGN_CONSENT_TEXT,
      },
      now,
    });
  }

  /**
   * N-09: Cleanup file storage secara reliable — pola sama dengan DocumentUseCases.
   *
   * 1. Jika cleanupQueue tersedia → enqueue ke background worker (BullMQ).
   * 2. Jika tidak → storageCleaner.safeDelete (inline, await).
   * 3. TIDAK ADA fire-and-forget atau fileStorage.deleteFile langsung.
   *
   * @param {string[]} filePaths
   * @param {string} [context]
   * @returns {Promise<{ queued: boolean, deleted: number, failed: number }>}
   */
  async _cleanupUploadedFiles(filePaths, context = "signature storage cleanup") {
    const safePaths = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
    if (!safePaths.length) {
      return { queued: false, deleted: 0, failed: 0 };
    }

    if (this.cleanupQueue && typeof this.cleanupQueue.enqueue === "function") {
      try {
        await this.cleanupQueue.enqueue({
          type: "delete_files",
          paths: safePaths,
          context,
        });
        return { queued: true, deleted: 0, failed: 0 };
      } catch (err) {
        logger.warn(`[${context}] Enqueue cleanup gagal, fallback ke inline: ${err.message}`);
      }
    }

    let deleted = 0;
    let failed = 0;
    for (const filePath of safePaths) {
      try {
        await this.storageCleaner.safeDelete(filePath);
        deleted += 1;
      } catch (err) {
        failed += 1;
        logger.warn(`[${context}] Gagal cleanup file ${filePath}: ${err.message}`);
      }
    }
    return { queued: false, deleted, failed };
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

    // ─── Step 1: Generate PDF ─────────────────────────────────────────────
    try {
      ({ signedFileBuffer, publicUrl, accessCode, auditTrailBuffer } = await this.pdfService.generateSignedPdf(
        documentVersionId,
        signaturesForPdf,
        {
          displayQrCode: options.displayQrCode,
          verificationUrl,
          auditTrailMode: options.auditTrailMode || "embedded",
        }
      ));
    } catch (pdfErr) {
      // D-04: Rollback signature jika PDF gagal
      await this._rollbackSignatures(createdSignatures, "pdf_generate");
      throw pdfErr;
    }

    // ─── Step 2: Post-PDF (accessCode, upload audit, persist, cache) ──────
    try {
      if (accessCode && typeof this.signatureRepository.rebindToSignedVersion !== "function") {
        await this.signatureRepository.update(firstSignatureId, { accessCode });
      }

      const signedFileHash = this.hasher.sha256Hex(signedFileBuffer);

      // D-14: pakai instance yang sudah di-inject di constructor. TIDAK ada `new` di sini.
      const auditTrailUrl = await this.auditTrailUploader.upload(userId, auditTrailBuffer);

      // D-05: Persist version + rebind signature ke versi final + update document dalam satu transaksi
      const newVersion = await this._persistSignedVersionAtomically({
        documentVersion,
        userId,
        publicUrl,
        signedFileHash,
        auditTrailUrl,
        signatureIds: (createdSignatures || []).map((s) => s.id).filter(Boolean),
        accessCode,
      });

      // Best-effort audit log — tidak menggagalkan response utama
      if (this.auditService) {
        try {
          await this.auditService.log(
            AuditAction.SIGN_PERSONAL,
            userId,
            documentVersion.documentId,
            "Membubuhkan tanda tangan mandiri.",
            req
          );
        } catch (auditErr) {
          logger.warn(
            `[DocumentSignatureUseCases] Best-effort audit log gagal: ${auditErr.message}`
          );
        }
      }

      // D-12: Cache pattern terpusat
      try {
        await invalidatePattern(docsListInvalidationPattern(userId));
      } catch (cacheErr) {
        logger.warn(
          `[DocumentSignatureUseCases] Gagal membatalkan cache list dokumen untuk user ${userId}: ${cacheErr.message}`
        );
      }

      return {
        versionId: newVersion.id,
        url: publicUrl,
        accessCode,
        auditTrailUrl,
        mode: "sync",
      };
    } catch (postPdfErr) {
      // D-04 + N-09: Rollback signature + cleanup file via StorageCleaner
      await this._rollbackSignatures(createdSignatures, "post_pdf");

      if (publicUrl) {
        await this._cleanupUploadedFiles(
          [publicUrl],
          `personal_sign_rollback:${documentVersionId}`
        );
      }

      throw postPdfErr;
    }
  }

  /**
   * D-05: Persist signed version + update document dalam satu transaksi.
   *
   * `withTransaction` dijamin ada di PrismaDocumentRepository. Kalau tidak
   * tersedia (mock/instance lama), ini misconfig dan harus fail loud —
   * TIDAK ada fallback non-transaction yang meninggalkan orphan version row.
   */
  async _persistSignedVersionAtomically({
    documentVersion,
    userId,
    publicUrl,
    signedFileHash,
    auditTrailUrl,
    signatureIds = [],
    accessCode = null,
  }) {
    if (typeof this.documentRepository.withTransaction !== "function") {
      throw CommonError.InternalServerError(
        "[DocumentSignatureUseCases] documentRepository.withTransaction wajib tersedia " +
        "untuk menjamin atomicity persist signed version."
      );
    }

    return this.documentRepository.withTransaction(async (tx) => {
      const newVersion = await this.versionRepository.create(
        {
          documentId: documentVersion.documentId,
          userId,
          url: publicUrl,
          hash: signedFileHash,
          signedFileHash,
          auditTrailUrl,
        },
        { transaction: tx }
      );

      if (
        signatureIds.length > 0 &&
        typeof this.signatureRepository.rebindToSignedVersion === "function"
      ) {
        await this.signatureRepository.rebindToSignedVersion(signatureIds, newVersion.id, {
          accessCode,
          transaction: tx,
        });
      }

      await this.documentRepository.update(
        documentVersion.documentId,
        {
          currentVersionId: newVersion.id,
          status: DocumentStatus.COMPLETED,
          signedFileUrl: publicUrl,
        },
        { transaction: tx }
      );

      return newVersion;
    });
  }

  /**
   * D-04: Rollback signature rows ketika step pasca-createMany gagal.
   * Best-effort — tidak throw, hanya log kalau gagal.
   *
   * @param {Array<{id: string}>} createdSignatures
   * @param {string} [tag] - Label untuk logging (mis. "pdf_generate", "post_pdf")
   */
  async _rollbackSignatures(createdSignatures, tag = "") {
    try {
      const createdIds = (createdSignatures || [])
        .map((s) => s.id)
        .filter(Boolean);

      if (createdIds.length > 0) {
        await this.signatureRepository.deleteManyByIds(createdIds);
      }
    } catch (cleanupErr) {
      logger.warn(
        `[DocumentSignatureUseCases] Gagal rollback signatures [${tag}]: ${cleanupErr.message}`
      );
    }
  }
}

export default DocumentSignatureUseCases;