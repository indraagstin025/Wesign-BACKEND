import SignatureError from "../errors/SignatureError.js";
import CommonError from "../errors/CommonError.js";
import crypto from "node:crypto";
import { DOCUMENT_LIMITS } from "../config/constants.js";
import { Hasher } from "../infrastructure/hashing/Hasher.js";
import { buildVerificationUrl } from "../utils/urlHelper.js";
import { validateSignatureImageUrl } from "../domain/SignatureValidator.js";
import { AuditTrailUploader } from "../infrastructure/pdf/AuditTrailUploader.js";
import { metrics } from "../lib/networkReliabilityMetrics.js";
import { isSigningJobEnabled } from "../config/signingJobConfig.js";
import { buildPayloadFingerprint } from "../utils/idempotencyFingerprint.js";

/**
 * @file signatureService.js
 * @description Service untuk membubuhkan tanda tangan ke PDF (Personal Signing).
 */
export class SignatureService {
  /**
   * [SQ-1] Object DI — konsisten dengan PackageUseCases, DocumentUseCases, dll.
   *
   * Phase 4: optional `signingJobService`. Bila SIGNING_JOB_ENABLED=true di env
   * dan dependency-nya tersedia, `addPersonalSignature` akan enqueue job alih-alih
   * memanggil `pdfService.generateSignedPdf` di request path.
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
   *
   * Dual-path (Phase 4):
   *   - SIGNING_JOB_ENABLED=false: flow lama sync — generate PDF di request,
   *     return final result.
   *   - SIGNING_JOB_ENABLED=true:  enqueue SigningJob, return { jobId, status }.
   *
   * Pre-validation (auth, version exists, sudah completed retry, dst) tetap
   * sinkron di kedua path agar user dapat 4xx cepat sebelum job dibuat.
   *
   * Signatures di-batch-create sync di kedua path supaya:
   *   - worker tidak perlu repo signature (single source of truth).
   *   - frontend yang submit ulang dengan idempotency key sama akan dapat
   *     job existing yang merujuk ke signature row yang sama.
   *   - rollback signatures pada permanent failure tetap simpel (nanti
   *     ditangani retry/cleanup).
   *
   * @param {string} userId
   * @param {string} documentVersionId
   * @param {Array<object>} signatures
   * @param {object} auditData
   * @param {object} options
   * @param {object} [req]
   * @param {object} [extras]
   * @param {string|null} [extras.idempotencyKey] - Header Idempotency-Key (Phase 4).
   *   Bila SIGNING_JOB_ENABLED=true wajib non-null (controller sudah
   *   memvalidasi via middleware requireIdempotencyKey).
   * @param {string|null} [extras.signingMode]   - "sync" | "job". Default
   *   ditentukan flag env. Caller boleh override saat test.
   */
  async addPersonalSignature(userId, documentVersionId, signatures, auditData, options, req = null, extras = {}) {
    // [SS-1] Validasi semua signatureImageUrl sebelum proses
    this._validatePersonalSignatureImages(signatures);

    const { user, documentVersion, document } = await this._loadPersonalSigningContext(userId, documentVersionId);

    if (document.status === "completed") {
      return this._buildAlreadyCompletedPersonalResponse(document, documentVersion);
    }

    await this._assertPersonalVersionLimit(documentVersion);

    // ── Phase 4: dual-path branching ──────────────────────────────────
    const wantsJob = extras.signingMode
      ? extras.signingMode === "job"
      : this._shouldEnqueueJob();

    if (wantsJob) {
      // Idempotent shortcut: kalau Idempotency-Key sudah dipakai, return
      // job existing tanpa membuat signature row baru. Mencegah double
      // signature row pada submit ulang yang umum (double-click,
      // network retry, dll).
      const existingJobResponse = await this._resolveExistingPersonalSigningJob({
        userId,
        document,
        documentVersionId,
        signatures,
        options,
        idempotencyKey: extras.idempotencyKey,
      });
      if (existingJobResponse) return existingJobResponse;
    }

    // [SP-1] Batch create signatures — 1 round-trip instead of N
    const signatureDataArray = this._buildPersonalSignatureRows(signatures, documentVersionId, userId, auditData);
    const createdSignatures = await this.signatureRepository.createMany(signatureDataArray);
    const firstSignatureId = createdSignatures[0].id;

    // [L-3] Pakai helper terpusat
    const verificationUrl = buildVerificationUrl(firstSignatureId);

    const signaturesForPdf = this._buildPersonalSignaturesForPdf(signatures, createdSignatures, user, auditData);

    if (wantsJob) {
      const jobResp = await this._enqueuePersonalSigningJob({
        userId,
        document,
        documentVersion,
        signaturesForPdf,
        firstSignatureId,
        verificationUrl,
        options,
        idempotencyKey: extras.idempotencyKey || null,
      });

      // Race protection: dua paralel request dengan key sama bisa
      // sama-sama lolos lookup di atas, lalu salah satu masuk
      // enqueueJob dan enqueueJob mengembalikan reused=true untuk yang
      // kalah race. Untuk request kalah race, signature row yang baru
      // saja kita buat tidak dipakai oleh job manapun → cleanup
      // supaya tidak ada orphan rows di DB.
      if (jobResp.reused) {
        await this._cleanupPersonalSignatureRowsAfterJobRace(createdSignatures);
      }
      return jobResp;
    }

    // ── Sync path (legacy) ────────────────────────────────────────────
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

  /**
   * @private
   * [SS-1] Validasi semua signatureImageUrl sebelum proses.
   */
  _validatePersonalSignatureImages(signatures) {
    for (const sig of signatures) {
      this._validateSignatureImageUrl(sig.signatureImageUrl);
    }
  }

  /**
   * @private
   * Load user + version + document, assert keberadaan dan ownership.
   * @returns {Promise<{user: object, documentVersion: object, document: object}>}
   */
  async _loadPersonalSigningContext(userId, documentVersionId) {
    const user = await this.userService.findById(userId);
    if (!user) {
      throw CommonError.NotFound("User tidak ditemukan.");
    }

    const documentVersion = await this.versionRepository.findById(documentVersionId);
    if (!documentVersion) {
      throw SignatureError.NotFound("Versi dokumen tidak ditemukan.");
    }

    // Security: Verifikasi kepemilikan dokumen
    const document = documentVersion.document;
    if (!document || String(document.userId) !== String(userId)) {
      throw CommonError.Forbidden("Anda tidak memiliki izin untuk menandatangani dokumen ini.");
    }

    return { user, documentVersion, document };
  }

  /**
   * @private
   * Retry shortcut: dokumen sudah completed → return final result existing.
   */
  async _buildAlreadyCompletedPersonalResponse(document, documentVersion) {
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

  /**
   * @private
   * [SS-2] Cek batas revisi dokumen.
   */
  async _assertPersonalVersionLimit(documentVersion) {
    const versionLimit = DOCUMENT_LIMITS.MAX_VERSION_LIMIT;
    const currentVersionCount = await this.versionRepository.countByDocumentId(documentVersion.documentId);
    if (currentVersionCount >= versionLimit) {
      throw SignatureError.BadRequest(`Batas revisi dokumen tercapai (${versionLimit}).`);
    }
  }

  /**
   * @private
   * Resolve job existing berdasarkan Idempotency-Key. Return response reuse
   * atau null bila tidak ada/idempotency tidak aktif.
   */
  async _resolveExistingPersonalSigningJob({ userId, document, documentVersionId, signatures, options, idempotencyKey }) {
    if (!idempotencyKey || !this.signingJobService?.findByIdempotencyKey) return null;

    const existing = await this.signingJobService.findByIdempotencyKey(userId, idempotencyKey);
    if (!existing) return null;

    // Strict scope check: type WAJIB "personal" dan documentId WAJIB cocok.
    // Kalau existing job ternyata bertipe package/group_finalize atau
    // merujuk dokumen lain, key sudah dipakai untuk request berbeda → 409.
    if (
      existing.type !== "personal" ||
      String(existing.documentId || "") !== String(document.id || "")
    ) {
      throw CommonError.Conflict(
        "Idempotency-Key sudah pernah dipakai untuk request yang berbeda. " +
          "Gunakan key baru untuk submit ulang.",
      );
    }

    // Validasi fingerprint untuk mencegah key reuse silent untuk payload
    // berbeda dengan target dokumen yang sama (mis. signature count berubah).
    const incomingFingerprint = this._buildPersonalFingerprintForRequest({
      document,
      documentVersionId,
      signatures,
      options,
    });
    this._assertFingerprintMatch(existing, incomingFingerprint);

    return {
      jobId: existing.id,
      status: existing.status,
      reused: true,
      mode: "job",
    };
  }

  /**
   * @private
   * [SP-1] Build array signature row untuk batch create.
   */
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
      ipAddress: auditData.ipAddress,
      userAgent: auditData.userAgent,
    }));
  }

  /**
   * @private
   * Bangun signatures untuk PDF embedding (gabungkan id hasil create + signer info).
   */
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

  /**
   * @private
   * Cleanup orphan signature rows saat kalah race idempotent enqueue.
   */
  async _cleanupPersonalSignatureRowsAfterJobRace(createdSignatures) {
    try {
      const createdIds = createdSignatures.map((s) => s.id);
      await this.signatureRepository.deleteManyByIds(createdIds);
    } catch (cleanupErr) {
      console.warn(
        `[signatureService] cleanup signature orphan setelah race lose gagal: ${cleanupErr.message}`,
      );
    }
  }

  /**
   * @private
   * Phase 4 dual-path helper.
   */
  _shouldEnqueueJob() {
    return Boolean(this.signingJobService) && isSigningJobEnabled();
  }

  /**
   * @private
   * Build payload fingerprint untuk request personal signing — disamakan
   * dengan yang ada di service signing job supaya shortcut path
   * konsisten dengan repository lookup.
   */
  _buildPersonalFingerprintForRequest({ document, documentVersionId, signatures, options }) {
    return buildPayloadFingerprint({
      type: "personal",
      payload: {
        documentVersionId,
        signatures: Array.isArray(signatures) ? signatures : [],
        options: { auditTrailMode: options?.auditTrailMode || "embedded" },
      },
      scope: { documentId: document?.id || null },
    });
  }

  /**
   * @private
   * Konsisten dengan repository: kalau existing job punya fingerprint
   * yang berbeda dari incoming, throw 409 alih-alih reuse silent.
   */
  _assertFingerprintMatch(existing, incomingFingerprint) {
    if (!existing.payloadFingerprint || !incomingFingerprint) return;
    if (existing.payloadFingerprint !== incomingFingerprint) {
      throw CommonError.Conflict(
        "Idempotency-Key sudah pernah dipakai untuk payload yang berbeda. " +
          "Gunakan key baru untuk submit ulang.",
      );
    }
  }

  /**
   * @private
   * Phase 4 enqueue path. Buat SigningJob lalu return { jobId, status }.
   * Caller (controller) akan return ke frontend supaya frontend mulai polling.
   */
  async _enqueuePersonalSigningJob({
    userId,
    document,
    documentVersion,
    signaturesForPdf,
    firstSignatureId,
    verificationUrl,
    options,
    idempotencyKey,
  }) {
    if (!this.signingJobService) {
      throw CommonError.InternalServerError(
        "signingJobService tidak di-inject; tidak bisa enqueue personal signing job.",
      );
    }
    if (!idempotencyKey) {
      // Defensive — controller seharusnya sudah memblokir lewat
      // requireIdempotencyKey middleware.
      throw CommonError.BadRequest(
        "Header 'Idempotency-Key' wajib diisi untuk submit personal signing.",
      );
    }

    // Strip data yang tidak perlu / besar dari signaturesForPdf supaya
    // payloadJson tetap ringan. signatureImageUrl tetap dibawa karena
    // dibutuhkan worker untuk embed (data URI atau https key Backblaze).
    const slimSignatures = signaturesForPdf.map((sig) => ({
      id: sig.id,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber,
      positionX: sig.positionX,
      positionY: sig.positionY,
      width: sig.width,
      height: sig.height,
      method: sig.method || "canvas",
      category: sig.category || "signing",
      signerName: sig.signerName,
      signerEmail: sig.signerEmail,
      ipAddress: sig.ipAddress,
      signedAt: sig.signedAt,
      metadata: sig.metadata || null,
    }));

    const enqueueResult = await this.signingJobService.enqueueJob({
      type: "personal",
      userId,
      documentId: document.id,
      idempotencyKey,
      payloadJson: {
        documentVersionId: documentVersion.id,
        firstSignatureId,
        signatures: slimSignatures,
        options: {
          displayQrCode: options.displayQrCode,
          verificationUrl,
          auditTrailMode: options.auditTrailMode || "embedded",
        },
      },
    });

    return {
      jobId: enqueueResult.jobId,
      status: enqueueResult.status,
      reused: enqueueResult.reused,
      mode: "job",
    };
  }

  /**
   * @private
   * Sync legacy path (flow lama). Tidak diubah behavior-nya.
   */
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
      mode: "sync",
    };
  }
}
