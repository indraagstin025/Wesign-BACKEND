import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { PERSONAL_SIGN_CONSENT_TEXT } from "../../config/documentConstants.js";
import { buildVerificationUrl } from "../../utils/urlHelper.js";
import { metrics } from "../../lib/networkReliabilityMetrics.js";
import { isSigningJobEnabled } from "../../config/signingJobConfig.js";
import { validateSignatureImageUrl } from "../../domain/SignatureValidator.js";
import logger from "../../utils/logger.js";

/**
 * Signing job-related use cases for packages.
 * Handles job enqueue, idempotency, and signature creation/validation.
 */
export class PackageSigningJobUseCases {
  /**
   * @param {object} deps
   * @param {object} deps.packageRepository
   * @param {object} deps.versionRepository
   * @param {object} deps.signingJobService
   */
  constructor({ packageRepository, versionRepository, signingJobService = null } = {}) {
    if (!packageRepository || !versionRepository) {
      throw CommonError.InternalServerError("PackageSigningJobUseCases: packageRepository dan versionRepository wajib diberikan.");
    }

    this.packageRepository = packageRepository;
    this.versionRepository = versionRepository;
    this.signingJobService = signingJobService;
  }

  /**
   * Validasi jumlah signature hasil create + [BUG-31] validasi format image.
   * Jika tidak sesuai, cleanup lalu throw error.
   */
  async createPackageSignaturesOrThrow(signaturesToCreate, contextLabel) {
    // ── [BUG-31 FIX] Validasi signatureImageUrl SEBELUM insert DB ──────
    // Sebelumnya Package TIDAK memvalidasi format/ukuran gambar tanda tangan
    // (Personal & Group sudah pakai `validateSignatureImageUrl`, Package
    // ketinggalan). Risiko:
    //   - Client kirim data URI raksasa (ratusan MB) → memory pressure
    //     server + DB storage bengkak.
    //   - Client kirim URL https ke domain berbahaya → SSRF saat PDF
    //     engine fetch gambar.
    //   - Client kirim string bukan gambar → PDF corrupt (silent failure).
    //
    // Validasi dilakukan di sini supaya kedua jalur (job enqueue path di
    // buildPackageSigningJobItem, dan sync path di _signSinglePackageItem)
    // sama-sama terlindungi.
    for (let i = 0; i < signaturesToCreate.length; i++) {
      const sig = signaturesToCreate[i];
      try {
        validateSignatureImageUrl(sig.signatureImageUrl, { allowHttps: true });
      } catch (err) {
        throw CommonError.BadRequest(
          `Tanda tangan #${i + 1} untuk "${contextLabel}" tidak valid: ${err.message}`,
        );
      }
    }

    const createdSignatures = await this.packageRepository.createPackageSignatures(signaturesToCreate);
    const createdSignatureIds = Array.isArray(createdSignatures)
      ? createdSignatures.map((signature) => signature?.id).filter(Boolean)
      : [];

    if (
      !Array.isArray(createdSignatures) ||
      createdSignatures.length !== signaturesToCreate.length ||
      createdSignatures.some((signature) => !signature?.id)
    ) {
      if (createdSignatureIds.length > 0) {
        await this.packageRepository.deleteSignaturesByIds(createdSignatureIds).catch(() => {});
      }

      throw CommonError.DatabaseError(
        `Jumlah tanda tangan paket yang dibuat tidak sesuai untuk ${contextLabel}.`
      );
    }

    return createdSignatures;
  }

  /**
   * Build response untuk package yang sudah completed (idempotent guard).
   */
  buildAlreadyCompletedPackageResponse(packageId, pkg) {
    logger.info(`[PackageSigningJob] Package signing retry resolved as already completed: package=${packageId}`);
    metrics.incr("package_sign.already_completed", { packageId });
    return {
      packageId,
      status: "completed",
      success: pkg.documents.map((packageDoc) => packageDoc.docVersion.document.id),
      failed: [],
      alreadySigned: true,
    };
  }

  /**
   * Lookup job existing berdasarkan idempotency key.
   */
  async resolveExistingPackageSigningJob({ userId, packageId, idempotencyKey }) {
    if (!idempotencyKey || !this.signingJobService?.findByIdempotencyKey) return null;

    const existing = await this.signingJobService.findByIdempotencyKey(userId, idempotencyKey);
    if (!existing) return null;

    if (existing.type !== "package" || String(existing.packageId || "") !== String(packageId || "")) {
      throw CommonError.Conflict(
        "Idempotency-Key sudah pernah dipakai untuk request yang berbeda. " +
        "Gunakan key baru untuk submit ulang.",
      );
    }

    return {
      jobId: existing.id,
      status: existing.status,
      reused: true,
      mode: "job",
    };
  }

  /**
   * Cleanup signature lama jika status package adalah partial_failure (retry).
   */
  async cleanupPartialFailurePackageSignatures(pkg) {
    if (pkg.status !== "partial_failure") return;

    logger.info("[PackageSigningJob] Retry signing - cleaning up old signatures from failed attempt...");
    for (const packageDoc of pkg.documents) {
      const doc = packageDoc.docVersion.document;
      if (doc.status === "completed") continue;

      const existingSigs = packageDoc.signatures || [];
      if (existingSigs.length > 0) {
        const sigIds = existingSigs.map((signature) => signature.id);
        await this.packageRepository.deleteSignaturesByIds(sigIds).catch(() => {});
      }
    }
  }

  /**
   * Check apakah harus enqueue job.
   */
  shouldEnqueueJob() {
    return Boolean(this.signingJobService) && isSigningJobEnabled();
  }

  /**
   * Validasi signing job service ready.
   */
  assertPackageSigningJobReady(idempotencyKey) {
    if (!this.signingJobService) {
      throw CommonError.InternalServerError(
        "signingJobService tidak di-inject; tidak bisa enqueue package signing job.",
      );
    }
    if (!idempotencyKey) {
      throw CommonError.BadRequest(
        "Header 'Idempotency-Key' wajib diisi untuk submit package signing.",
      );
    }
  }

  /**
   * Mark package completed jika semua item sudah completed (job items kosong).
   */
  async markPackageCompletedWhenNoJobItems(pkg, userId, invalidatePkgsListCache) {
    try {
      await this.packageRepository.updatePackageStatus(pkg.id, "completed");
    } catch (psErr) {
      logger.warn(
        `[PackageSigningJob] gagal update package status saat semua item sudah completed: ${psErr.message}`,
      );
    }

    await invalidatePkgsListCache(userId);
    return {
      packageId: pkg.id,
      status: "completed",
      success: pkg.documents.map((p) => p.docVersion.document.id),
      failed: [],
      alreadySigned: true,
      mode: "sync",
    };
  }

  /**
   * Cleanup signature yang orphan setelah race lose (reused=true).
   */
  async cleanupReusedPackageSigningJobSignatures(enqueueResult, allCreatedSignatureIds) {
    if (!enqueueResult.reused || allCreatedSignatureIds.length === 0) return;

    try {
      await this.packageRepository.deleteSignaturesByIds(allCreatedSignatureIds);
    } catch (cleanupErr) {
      logger.warn(
        `[PackageSigningJob] cleanup PackageSignature orphan setelah race lose gagal: ${cleanupErr.message}`,
      );
    }
  }

  /**
   * Bangun satu job item untuk dokumen paket.
   *
   * @returns {Promise<{item: object, createdSignatureIds: string[]}|null>}
   *   null jika dokumen sudah completed (retry case) dan harus di-skip.
   */
  async buildPackageSigningJobItem({
    packageDoc,
    signaturesPayload,
    user,
    userId,
    userIpAddress,
    userAgent = null,
    auditTrailMode,
    signedAt,
    versionLimit,
  }) {
    const originalDocId = packageDoc.docVersion.document.id;
    const originalVersionId = packageDoc.docVersion.id;
    const docTitle = packageDoc.docVersion.document.title;

    // Skip dokumen yang sudah completed (retry case).
    if (packageDoc.docVersion.document.status === "completed") {
      return null;
    }

    const currentVersionCount = await this.versionRepository.countByDocumentId(originalDocId);
    if (currentVersionCount >= versionLimit) {
      throw DocumentError.RevisionLimitReached(`Batas revisi "${docTitle}" tercapai.`);
    }

    const signaturesForThisDoc = signaturesPayload.filter((sig) => sig.packageDocId === packageDoc.id);
    if (signaturesForThisDoc.length === 0) {
      throw CommonError.BadRequest(`Konfigurasi tanda tangan tidak ditemukan untuk "${docTitle}".`);
    }

    const consentTimestamp = signedAt || new Date();
    const signaturesToCreate = signaturesForThisDoc.map((sig) => ({
      packageDocumentId: packageDoc.id,
      signerId: userId,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber,
      positionX: sig.positionX,
      positionY: sig.positionY,
      width: sig.width,
      height: sig.height,
      method: sig.method || "canvas",
      category: sig.category || "signing",
      metadata: sig.metadata || undefined,
      consentText: PERSONAL_SIGN_CONSENT_TEXT,
      consentTimestamp,
      ipAddress: userIpAddress,
      userAgent,
    }));

    const createdSignatures = await this.createPackageSignaturesOrThrow(signaturesToCreate, docTitle);
    // Track ids per item supaya bisa cleanup kalau enqueue ternyata
    // reused (race lose) di akhir.
    const createdSignatureIds = createdSignatures.map((s) => s.id);
    const firstSignatureId = createdSignatures[0].id;
    const verificationUrl = buildVerificationUrl(firstSignatureId);
    const displayQrCode = signaturesForThisDoc[0].displayQrCode ?? true;

    const slimSignatures = signaturesForThisDoc.map((sig, index) => ({
      id: createdSignatures[index].id,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber,
      positionX: sig.positionX,
      positionY: sig.positionY,
      width: sig.width,
      height: sig.height,
      method: sig.method || "canvas",
      category: sig.category || "signing",
      signerName: user.name,
      signerEmail: user.email,
      signerPhone: user.phoneNumber || null,
      ipAddress: userIpAddress,
      userAgent,
      consentText: PERSONAL_SIGN_CONSENT_TEXT,
      consentTimestamp,
      signedAt,
      metadata: sig.metadata || null,
    }));

    return {
      createdSignatureIds,
      item: {
        packageDocumentId: packageDoc.id,
        documentId: originalDocId,
        documentVersionId: originalVersionId,
        firstSignatureId,
        signatures: slimSignatures,
        options: {
          displayQrCode,
          verificationUrl,
          auditTrailMode: auditTrailMode || "embedded",
        },
      },
    };
  }

  /**
   * Pre-create signature row per item lalu enqueue job.
   */
  async enqueuePackageSigningJob({
    pkg,
    userId,
    user,
    signaturesPayload,
    userIpAddress,
    userAgent = null,
    auditTrailMode,
    idempotencyKey,
    invalidatePkgsListCache,
  }) {
    this.assertPackageSigningJobReady(idempotencyKey);

    const versionLimit = DOCUMENT_LIMITS.MAX_VERSION_LIMIT;
    const signedAt = new Date();
    const items = [];
    const allCreatedSignatureIds = [];

    try {
      for (const packageDoc of pkg.documents) {
        const built = await this.buildPackageSigningJobItem({
          packageDoc,
          signaturesPayload,
          user,
          userId,
          userIpAddress,
          userAgent,
          auditTrailMode,
          signedAt,
          versionLimit,
        });

        // Dokumen sudah completed (retry case) → skip tanpa membuat item.
        if (!built) continue;

        items.push(built.item);
        allCreatedSignatureIds.push(...built.createdSignatureIds);
      }

      if (items.length === 0) {
        return this.markPackageCompletedWhenNoJobItems(pkg, userId, invalidatePkgsListCache);
      }

      const enqueueResult = await this.signingJobService.enqueueJob({
        type: "package",
        userId,
        packageId: pkg.id,
        idempotencyKey,
        payloadJson: {
          packageId: pkg.id,
          items,
        },
      });

      // Race protection: kalau enqueue mengembalikan reused=true berarti
      // ada job lain dengan key sama yang sudah dibuat (misalnya request
      // paralel yang barusan menang race). Signature row yang baru kita
      // buat tidak dipakai job manapun → cleanup supaya tidak ada orphan.
      await this.cleanupReusedPackageSigningJobSignatures(enqueueResult, allCreatedSignatureIds);

      return {
        jobId: enqueueResult.jobId,
        status: enqueueResult.status,
        reused: enqueueResult.reused,
        mode: "job",
      };
    } catch (err) {
      if (allCreatedSignatureIds.length > 0) {
        await this.packageRepository.deleteSignaturesByIds(allCreatedSignatureIds).catch(() => {});
      }
      throw err;
    }
  }
}