// File: workers/signingOutcomeHandlers.js
//
// Bertanggung jawab atas DB side-effect setelah PDF signing core SUKSES,
// per tipe job (personal / group_finalize / package). Dipanggil oleh
// `signingJobProcessor` sebelum `markCompleted`.
//
// Idempotency:
//   - Sebelum membuat DocumentVersion baru, handler cek apakah versi dengan
//     `signedFileHash` yang sama sudah pernah dibuat (mis. DB commit sukses
//     tapi `markCompleted` job-row gagal di run sebelumnya). Jika ya, reuse
//     existing.
//   - Storage key sudah deterministic per job (dipasang di Phase 3 fix), jadi
//     retry job upload ke key yang sama → tidak ada orphan.
//
// Phase 4 scope:
//   - personal: tugas paling sering. Buat DocumentVersion baru, attach
//     accessCode ke first signature, update Document → status=completed.
//   - group_finalize / package: stub. Akan diisi di Phase 4c/4d. Kalau
//     dipanggil sebelum implementasi, throw error eksplisit supaya
//     processor mark failed dengan code yang jelas.

import CommonError from "../errors/CommonError.js";
import logger from "../utils/logger.js";
import { mapWorkerError } from "../errors/workerErrorMapper.js";
import { invalidatePattern } from "../lib/cache.js";
import { invalidateGroupDocumentMutationCache } from "../application/group-management/GroupCacheHelper.js";

/**
 * @private
 * Invalidate cache list yang terdampak ketika worker menyelesaikan
 * signing. Best-effort; cache miss tidak boleh menggagalkan outcome.
 */
async function invalidateAffectedCaches({ userId, groupId = null, isPackage = false }) {
  if (!userId) return;
  try {
    await invalidatePattern(`docs:list:${userId}:*`);
    if (groupId) {
      await invalidateGroupDocumentMutationCache(groupId);
    }
    if (isPackage) {
      await invalidatePattern(`pkgs:list:${userId}:*`);
    }
  } catch (err) {
    logger.warn(`[outcome] cache invalidation gagal: ${err.message}`);
  }
}

/**
 * @param {object} deps
 * @param {object} deps.versionRepository
 * @param {object} deps.documentRepository
 * @param {object} deps.signatureRepository - PrismaSignatureRepository (untuk personal accessCode update).
 * @param {object} [deps.groupSignatureRepository] - Untuk attach accessCode di group_finalize outcome.
 * @param {object} [deps.groupDocumentWorkflowRepository] - Untuk outcome group_finalize atomik.
 * @param {object} [deps.packageRepository]   - Untuk finalize package per item (Phase 4d).
 * @param {object} [deps.auditService]      - Optional; bila ada, log SIGN_DOCUMENT_PERSONAL/GROUP/PACKAGE.
 */
export class SigningOutcomeHandlers {
  constructor({
    versionRepository,
    documentRepository,
    signatureRepository,
    groupSignatureRepository = null,
    groupDocumentWorkflowRepository = null,
    packageRepository = null,
    auditService = null,
  }) {
    if (!versionRepository) throw CommonError.InternalServerError("versionRepository wajib.");
    if (!documentRepository) throw CommonError.InternalServerError("documentRepository wajib.");
    this.versionRepository = versionRepository;
    this.documentRepository = documentRepository;
    this.signatureRepository = signatureRepository || null;
    this.groupSignatureRepository = groupSignatureRepository || null;
    this.groupDocumentWorkflowRepository = groupDocumentWorkflowRepository || null;
    this.packageRepository = packageRepository || null;
    this.auditService = auditService;
  }

  /**
   * Dispatcher utama. Processor cukup memanggil method ini.
   *
   * @param {object} job - Job row hasil claim.
   * @param {object} workerResult - { publicUrl, accessCode, signedFileHash, auditTrailUrl }.
   * @param {object} [extras]
   * @param {(payload: object, meta: object) => Promise<object>} [extras.runWorker]
   *   Diperlukan oleh handler `package` yang memanggil pool.run per dokumen.
   *   Personal/group_finalize tidak memakainya.
   * @returns {Promise<object>} resultJson final yang akan disimpan job-row.
   */
  async handle(job, workerResult, extras = {}) {
    switch (job.type) {
      case "personal":
        return this._handlePersonal(job, workerResult);
      case "group_finalize":
        return this._handleGroupFinalize(job, workerResult);
      case "package":
        return this._handlePackage(job, extras);
      default:
        throw CommonError.BadRequest(`Tipe job tidak dikenal: ${job.type}`);
    }
  }

  // ─── Personal ────────────────────────────────────────────────────────

  /**
   * Personal signing outcome:
   *   1. Idempotent guard: kalau resultJson lama sudah berisi versionId,
   *      atau DocumentVersion dengan signedFileHash sama sudah ada, reuse.
   *   2. Buat DocumentVersion baru.
   *   3. Pasang accessCode ke first signature dari payload (bila ada).
   *   4. Update Document → currentVersionId, status=completed, signedFileUrl.
   */
  async _handlePersonal(job, workerResult) {
    const payload = job.payloadJson || {};
    const documentVersionId = payload.documentVersionId;
    const firstSignatureId = payload.firstSignatureId || null;

    this._assertPersonalOutcomePayload(payload, workerResult);

    // 1. Idempotent guard via resultJson.versionId (markCompleted sukses
    //    dari run sebelumnya tidak terjadi, tapi versi mungkin sudah dibuat).
    const reusePrev = await this._reusePersonalVersionFromPreviousResult(job, workerResult, payload);
    if (reusePrev) return reusePrev;

    // 2. Idempotent guard via document state. P12 signing menghasilkan
    //    hash berbeda setiap attempt, jadi `findBySignedFileHash` tidak
    //    selalu match saat retry. Sebagai gantinya: kalau dokumen sumber
    //    sudah `completed` dan punya `signedFileUrl`, artinya run
    //    sebelumnya sudah commit DB sukses tetapi `markCompleted` job
    //    gagal — reuse version aktif tanpa create baru.
    const { result: reuseCompleted, sourceVersion } =
      await this._reusePersonalVersionFromCompletedDocument(job, documentVersionId, workerResult, payload);
    if (reuseCompleted) return reuseCompleted;

    // 3. Idempotent guard via signedFileHash unique. Kalau hash sudah
    //    pernah jadi version (artinya retry attempt sebelumnya commit DB),
    //    reuse.
    const reuseHash = await this._reusePersonalVersionFromSignedHash(job, workerResult, payload);
    if (reuseHash) return reuseHash;

    // 4. Buat DocumentVersion baru.
    const newVersion = await this.versionRepository.create({
      documentId: sourceVersion.documentId,
      userId: job.userId,
      url: workerResult.publicUrl,
      hash: workerResult.signedFileHash,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
    });

    // 5. Rebind signature personal ke versi final & pasang accessCode ke seluruh batch.
    const personalSignatureIds = Array.isArray(payload.signatures)
      ? payload.signatures.map((s) => s.id).filter(Boolean)
      : [];
    if (firstSignatureId && !personalSignatureIds.includes(firstSignatureId)) {
      personalSignatureIds.unshift(firstSignatureId);
    }
    if (
      personalSignatureIds.length > 0 &&
      typeof this.signatureRepository?.rebindToSignedVersion === "function"
    ) {
      await this.signatureRepository.rebindToSignedVersion(personalSignatureIds, newVersion.id, {
        accessCode: workerResult.accessCode || null,
      });
    } else {
      await this._updatePersonalAccessCode(firstSignatureId, workerResult.accessCode);
    }

    // 6. Update Document.
    await this.documentRepository.update(sourceVersion.documentId, {
      currentVersionId: newVersion.id,
      status: "completed",
      signedFileUrl: workerResult.publicUrl,
    });

    // 7. Audit (best-effort).
    await this._auditPersonalOutcome(job, sourceVersion);

    // 8. Cache invalidation list dokumen.
    await invalidateAffectedCaches({ userId: job.userId });

    return this._buildPersonalResult({ workerResult, payload, version: newVersion });
  }

  /** @private Validasi payload + workerResult personal. */
  _assertPersonalOutcomePayload(payload, workerResult) {
    if (!payload.documentVersionId) {
      throw CommonError.BadRequest("payload.documentVersionId wajib untuk personal signing.");
    }
    if (!workerResult?.signedFileHash) {
      throw CommonError.InternalServerError("workerResult.signedFileHash wajib.");
    }
  }

  /** @private Reuse version dari resultJson.versionId (run sebelumnya). */
  async _reusePersonalVersionFromPreviousResult(job, workerResult, payload) {
    const previousResult = job.resultJson || {};
    if (!previousResult.versionId) return null;

    const existing = await this.versionRepository.findMetadataById(previousResult.versionId);
    if (!existing) return null;

    const accessCode = await this._loadPersonalAccessCode(existing.documentId);
    return this._buildPersonalResult({ workerResult, payload, version: existing, accessCodeOverride: accessCode });
  }

  /**
   * @private
   * Reuse version aktif kalau dokumen sumber sudah completed (DB commit
   * sukses tapi markCompleted gagal di run sebelumnya).
   * @returns {Promise<{result: object|null, sourceVersion: object}>}
   */
  async _reusePersonalVersionFromCompletedDocument(job, documentVersionId, workerResult, payload) {
    const sourceVersion = await this.versionRepository.findMetadataById(documentVersionId);
    if (!sourceVersion) {
      throw CommonError.NotFound(`DocumentVersion ${documentVersionId} tidak ditemukan.`);
    }

    const documentNow = await this.documentRepository.findByIdSimple(sourceVersion.documentId);
    if (!documentNow || documentNow.deletedAt) {
      throw CommonError.NotFound(`Dokumen ${sourceVersion.documentId} tidak ditemukan atau sudah dihapus.`);
    }
    if (
      documentNow.status === "completed" &&
      documentNow.currentVersionId &&
      documentNow.currentVersionId !== documentVersionId
    ) {
      const finalVersion = await this.versionRepository.findMetadataById(documentNow.currentVersionId);
      if (finalVersion) {
        logger.info(
          `[outcome.personal] reuse current version (document already completed) jobId=${job.id} versionId=${finalVersion.id}`,
        );
        const accessCode = await this._loadPersonalAccessCode(finalVersion.documentId);
        return {
          result: this._buildPersonalResult({ workerResult, payload, version: finalVersion, accessCodeOverride: accessCode }),
          sourceVersion,
        };
      }
    }
    if (documentNow.expiresAt && new Date(documentNow.expiresAt) < new Date()) {
      throw CommonError.BadRequest("Dokumen telah kedaluwarsa dan tidak dapat ditandatangani.");
    }
    if (documentNow.status === "archived" || documentNow.status === "rejected") {
      throw CommonError.Conflict(`Dokumen berstatus '${documentNow.status}' tidak dapat difinalisasi.`);
    }
    if (
      documentNow.currentVersionId &&
      String(documentNow.currentVersionId) !== String(documentVersionId)
    ) {
      throw CommonError.Conflict(
        "Versi dokumen sumber sudah berubah sebelum penandatanganan selesai. Mulai ulang pada versi aktif.",
      );
    }

    return { result: null, sourceVersion };
  }

  /** @private Reuse version yang signedFileHash-nya sama (retry commit DB sebelumnya). */
  async _reusePersonalVersionFromSignedHash(job, workerResult, payload) {
    const existingVersion = await this.versionRepository.findBySignedFileHash?.(workerResult.signedFileHash);
    if (!existingVersion) return null;

    logger.info(
      `[outcome.personal] reuse existing version by signedFileHash jobId=${job.id} versionId=${existingVersion.id}`,
    );
    const accessCode = await this._loadPersonalAccessCode(existingVersion.documentId);
    return this._buildPersonalResult({ workerResult, payload, version: existingVersion, accessCodeOverride: accessCode });
  }

  /** @private Pasang accessCode ke signature pertama (best-effort). */
  async _updatePersonalAccessCode(firstSignatureId, accessCode) {
    if (!accessCode || !firstSignatureId || !this.signatureRepository?.update) return;
    try {
      await this.signatureRepository.update(firstSignatureId, { accessCode });
    } catch (err) {
      logger.warn(
        `[outcome.personal] gagal update accessCode signature ${firstSignatureId}: ${err.message}`,
      );
    }
  }

  /** @private Audit log personal outcome (best-effort). */
  async _auditPersonalOutcome(job, sourceVersion) {
    if (!this.auditService?.log) return;
    try {
      await this.auditService.log(
        "SIGN_DOCUMENT_PERSONAL",
        job.userId,
        sourceVersion.documentId,
        "Membubuhkan tanda tangan mandiri (via SigningJob).",
      );
    } catch (err) {
      logger.warn(`[outcome.personal] audit log gagal: ${err.message}`);
    }
  }

  _buildPersonalResult({ workerResult, payload, version, accessCodeOverride = null }) {
    // Saat reuse versi existing (idempotent guard), hash/url di
    // result HARUS mengikuti versi tersimpan di DB — bukan dari
    // workerResult attempt sekarang. P12 timestamp membuat hash
    // berbeda antar attempt; result yang menyajikan hash baru +
    // versionId lama akan terlihat kontradiktif untuk frontend
    // yang download lalu verify.
    const reused = workerResult.signedFileHash !== version.signedFileHash;
    // accessCode juga harus stabil per dokumen final: kalau retry
    // memunculkan accessCode baru di workerResult padahal DB sudah
    // menyimpan accessCode lama, frontend yang verify dari DB akan
    // menerima code yang tidak match dengan response submit.
    //
    // Reused path: gunakan stored accessCode (override) saja. Jangan
    // fallback ke workerResult.accessCode — itu code retry baru yang
    // belum pernah commit ke DB, sehingga akan menyesatkan frontend.
    const accessCode = reused
      ? (accessCodeOverride || null)
      : (workerResult.accessCode || null);
    return {
      publicUrl: version.url || workerResult.publicUrl,
      accessCode,
      signedFileHash: version.signedFileHash || workerResult.signedFileHash,
      auditTrailUrl: version.auditTrailUrl || workerResult.auditTrailUrl || null,
      signedPdfKey: workerResult.signedPdfKey || null,
      auditTrailKey: workerResult.auditTrailKey || null,
      documentId: version.documentId,
      versionId: version.id,
      documentVersionId: payload.documentVersionId || null,
      reusedExistingVersion: reused,
    };
  }

  /**
   * @private
   * Best-effort lookup accessCode final dari signature DB.
   * Dipakai saat reuse path untuk konsistensi dengan response submit
   * sebelumnya. Kalau gagal, return null.
   */
  async _loadPersonalAccessCode(documentId) {
    if (!this.signatureRepository?.findFinalAccessCodeByDocumentId) return null;
    try {
      return await this.signatureRepository.findFinalAccessCodeByDocumentId(documentId);
    } catch (err) {
      logger.warn(`[outcome.personal] gagal load accessCode untuk doc ${documentId}: ${err.message}`);
      return null;
    }
  }

  // ─── Group finalize / Package ────────────────────────────────────────

  /**
   * Catatan socket emit:
   * Worker process tidak memegang Socket.IO instance. API service yang
   * memantau status job (via polling endpoint atau Redis pub/sub) akan
   * meng-emit `group_document_update` setelah melihat job berstatus
   * `completed`. Pendekatan via Redis pub/sub adalah follow-up
   * post-rollout (Phase 6 backlog).
   */
  async _handleGroupFinalize(job, workerResult) {
    const payload = job.payloadJson || {};
    const documentVersionId = payload.documentVersionId;
    const firstSignatureId = payload.firstSignatureId || null;

    this._assertGroupFinalizeOutcomePayload(job, payload, workerResult);

    // 1. Idempotent guard via resultJson.versionId.
    const reusePrev = await this._reuseGroupFinalizeFromPreviousResult(job, workerResult, payload);
    if (reusePrev) return reusePrev;

    if (this.groupDocumentWorkflowRepository?.finalizeGroupOutcomeAtomic) {
      const outcome = await this.groupDocumentWorkflowRepository.finalizeGroupOutcomeAtomic({
        documentId: job.documentId,
        groupId: job.groupId,
        userId: job.userId,
        publicUrl: workerResult.publicUrl,
        signedFileHash: workerResult.signedFileHash,
        auditTrailUrl: workerResult.auditTrailUrl || null,
        firstSignatureId,
        accessCode: workerResult.accessCode || null,
        expectedSourceVersionId: documentVersionId,
      });

      await this._auditGroupFinalizeOutcome(job);
      await invalidateAffectedCaches({ userId: job.userId, groupId: job.groupId });

      return this._buildGroupFinalizeResult({
        workerResult,
        payload,
        version: outcome.version,
        job,
        accessCodeOverride: outcome.accessCode,
      });
    }

    // 2. Idempotent guard via document state. Sama dengan personal: P12
    //    hash bisa beda antar attempt, jadi kita lihat status dokumen.
    const reuseCompleted = await this._reuseGroupFinalizeFromCompletedDocument(job, documentVersionId, workerResult, payload);
    if (reuseCompleted) return reuseCompleted;

    // 3. Idempotent guard via signedFileHash.
    const reuseHash = await this._reuseGroupFinalizeFromSignedHash(job, workerResult, payload);
    if (reuseHash) return reuseHash;

    // 4. Buat DocumentVersion baru.
    const newVersion = await this.versionRepository.create({
      documentId: job.documentId,
      userId: job.userId,
      url: workerResult.publicUrl,
      hash: workerResult.signedFileHash,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
    });

    // 5. Rebind signature grup ke versi final & pasang accessCode ke seluruh signer.
    if (typeof this.groupSignatureRepository?.rebindVersionSignatures === "function") {
      await this.groupSignatureRepository.rebindVersionSignatures(documentVersionId, newVersion.id, {
        accessCode: workerResult.accessCode || null,
      });
    } else {
      await this._updateGroupFinalizeAccessCode(firstSignatureId, workerResult.accessCode);
    }

    // 6. Update Document → status COMPLETED.
    await this.documentRepository.update(job.documentId, {
      currentVersionId: newVersion.id,
      status: "completed",
      signedFileUrl: workerResult.publicUrl,
    });

    // 7. Audit log (best-effort).
    await this._auditGroupFinalizeOutcome(job);

    // 8. Cache invalidation list dokumen.
    await invalidateAffectedCaches({ userId: job.userId, groupId: job.groupId });

    return this._buildGroupFinalizeResult({ workerResult, payload, version: newVersion, job });
  }

  /** @private Validasi payload + workerResult group finalize. */
  _assertGroupFinalizeOutcomePayload(job, payload, workerResult) {
    if (!job.documentId) {
      throw CommonError.BadRequest("job.documentId wajib untuk group_finalize.");
    }
    if (!job.groupId) {
      throw CommonError.BadRequest("job.groupId wajib untuk group_finalize.");
    }
    if (!payload.documentVersionId) {
      throw CommonError.BadRequest("payload.documentVersionId wajib untuk group_finalize.");
    }
    if (!workerResult?.signedFileHash) {
      throw CommonError.InternalServerError("workerResult.signedFileHash wajib.");
    }
  }

  /** @private Reuse version dari resultJson.versionId (run sebelumnya). */
  async _reuseGroupFinalizeFromPreviousResult(job, workerResult, payload) {
    const previousResult = job.resultJson || {};
    if (!previousResult.versionId) return null;

    const existing = await this.versionRepository.findMetadataById(previousResult.versionId);
    if (!existing) return null;

    const accessCode = await this._loadGroupAccessCode(job.documentId);
    return this._buildGroupFinalizeResult({ workerResult, payload, version: existing, job, accessCodeOverride: accessCode });
  }

  /** @private Reuse version aktif kalau dokumen sudah completed. */
  async _reuseGroupFinalizeFromCompletedDocument(job, documentVersionId, workerResult, payload) {
    const documentNow = await this.documentRepository.findByIdSimple(job.documentId);
    if (!documentNow || documentNow.deletedAt) {
      throw CommonError.NotFound(`Dokumen ${job.documentId} tidak ditemukan atau sudah dihapus.`);
    }
    if (
      documentNow.status === "completed" &&
      documentNow.currentVersionId &&
      documentNow.currentVersionId !== documentVersionId
    ) {
      const finalVersion = await this.versionRepository.findMetadataById(documentNow.currentVersionId);
      if (finalVersion) {
        logger.info(
          `[outcome.group_finalize] reuse current version (document already completed) jobId=${job.id} versionId=${finalVersion.id}`,
        );
        const accessCode = await this._loadGroupAccessCode(job.documentId);
        return this._buildGroupFinalizeResult({ workerResult, payload, version: finalVersion, job, accessCodeOverride: accessCode });
      }
    }
    if (documentNow.expiresAt && new Date(documentNow.expiresAt) < new Date()) {
      throw CommonError.BadRequest("Dokumen telah kedaluwarsa dan tidak dapat difinalisasi.");
    }
    if (documentNow.status === "archived" || documentNow.status === "rejected") {
      throw CommonError.Conflict(`Dokumen berstatus '${documentNow.status}' tidak dapat difinalisasi.`);
    }
    if (
      documentNow.currentVersionId &&
      String(documentNow.currentVersionId) !== String(documentVersionId)
    ) {
      throw CommonError.Conflict(
        "Versi dokumen sumber sudah berubah sebelum finalisasi selesai. Mulai ulang finalisasi pada versi terbaru.",
      );
    }
    return null;
  }

  /** @private Reuse version yang signedFileHash-nya sama. */
  async _reuseGroupFinalizeFromSignedHash(job, workerResult, payload) {
    const existingVersion = await this.versionRepository.findBySignedFileHash?.(workerResult.signedFileHash);
    if (!existingVersion) return null;

    logger.info(
      `[outcome.group_finalize] reuse existing version by signedFileHash jobId=${job.id} versionId=${existingVersion.id}`,
    );
    const accessCode = await this._loadGroupAccessCode(job.documentId);
    return this._buildGroupFinalizeResult({ workerResult, payload, version: existingVersion, job, accessCodeOverride: accessCode });
  }

  /** @private Pasang accessCode ke first group signature (best-effort). */
  async _updateGroupFinalizeAccessCode(firstSignatureId, accessCode) {
    if (!accessCode || !firstSignatureId || !this.groupSignatureRepository?.update) return;
    try {
      await this.groupSignatureRepository.update(firstSignatureId, { accessCode });
    } catch (err) {
      logger.warn(
        `[outcome.group_finalize] gagal update accessCode signature ${firstSignatureId}: ${err.message}`,
      );
    }
  }

  /** @private Audit log group finalize outcome (best-effort). */
  async _auditGroupFinalizeOutcome(job) {
    if (!this.auditService?.log) return;
    try {
      await this.auditService.log(
        "SIGN_DOCUMENT_GROUP",
        job.userId,
        job.documentId,
        "Finalisasi dokumen grup (via SigningJob).",
      );
    } catch (err) {
      logger.warn(`[outcome.group_finalize] audit log gagal: ${err.message}`);
    }
  }

  _buildGroupFinalizeResult({ workerResult, payload, version, job, accessCodeOverride = null }) {
    // Sama dengan personal: hash/url dari version row yang dipakai,
    // bukan dari workerResult attempt sekarang. accessCode di reuse
    // path memakai stored value saja — tidak fallback ke workerResult
    // agar frontend tidak menerima code retry yang tidak commit DB.
    const reused = workerResult.signedFileHash !== version.signedFileHash;
    const accessCode = reused
      ? (accessCodeOverride || null)
      : (workerResult.accessCode || null);
    return {
      publicUrl: version.url || workerResult.publicUrl,
      accessCode,
      signedFileHash: version.signedFileHash || workerResult.signedFileHash,
      auditTrailUrl: version.auditTrailUrl || workerResult.auditTrailUrl || null,
      signedPdfKey: workerResult.signedPdfKey || null,
      auditTrailKey: workerResult.auditTrailKey || null,
      documentId: job.documentId,
      groupId: job.groupId,
      versionId: version.id,
      documentVersionId: payload.documentVersionId || null,
      reusedExistingVersion: reused,
    };
  }

  /**
   * @private
   */
  async _loadGroupAccessCode(documentId) {
    if (!this.groupSignatureRepository?.findFinalAccessCodeByDocumentId) return null;
    try {
      return await this.groupSignatureRepository.findFinalAccessCodeByDocumentId(documentId);
    } catch (err) {
      logger.warn(`[outcome.group_finalize] gagal load accessCode untuk doc ${documentId}: ${err.message}`);
      return null;
    }
  }

  // ─── Package ─────────────────────────────────────────────────────────

  /**
   * Package signing outcome:
   *   - Loop dokumen di payload.items secara sequential (memory-friendly).
   *   - Per item:
   *     * Idempotent skip kalau Document.status === "completed" (retry job).
   *     * Build deterministic storage keys per item.
   *     * Panggil runWorker(payload) → pool.run di processor.
   *     * Sukses: finalizePackageItemDb (atomic create version + update package
   *       doc + update document) + update accessCode signature.
   *     * Gagal: append ke `failed` array, lanjut item berikutnya.
   *   - Setelah loop: updatePackageStatus(packageId, "completed" | "partial_failure").
   *   - Result shape sesuai design:
   *       { packageId, status, success: [docIds], failed: [{ documentId, error }] }
   */
  async _handlePackage(job, extras = {}) {
    this._assertPackageOutcomeReady(extras);
    const runWorker = extras.runWorker;
    const { items, packageId } = this._parsePackageOutcomePayload(job);

    const success = [];
    const failed = [];
    const itemResults = [];

    for (const item of items) {
      const documentId = item.documentId;
      try {
        // Idempotent skip: dokumen mungkin sudah completed dari run sebelumnya.
        if (await this._skipCompletedPackageItemIfNeeded(documentId, success, itemResults)) {
          continue;
        }

        const storageKeys = this._buildPackageItemStorageKeys(job, documentId);
        const itemResult = await this._runPackageItemWorker(runWorker, job, item, storageKeys);

        // Atomic finalize per item (DocumentVersion + PackageDocument + Document).
        await this._finalizePackageItem({ packageId, item, job, itemResult });

        // Pasang accessCode ke first signature item (best-effort).
        await this._updatePackageItemAccessCode(item, itemResult);

        this._recordPackageItemSuccess({ success, itemResults, documentId, itemResult, storageKeys });
      } catch (err) {
        // Transient → throw supaya processor requeue seluruh job.
        await this._handlePackageItemTransientFailure({ job, packageId, documentId, err, success, failed, itemResults });
        // Permanent error → collect dan lanjut item berikutnya.
        this._recordPackageItemPermanentFailure({ failed, itemResults, documentId, err });
      }
    }

    // Update status package + audit + cache (best-effort).
    const packageStatus = failed.length === 0 ? "completed" : "partial_failure";
    await this._finalizePackageOutcomeStatus(job, packageId, packageStatus, success, failed);

    // Hard fail kalau SEMUA item gagal — jangan tandai job completed.
    this._throwIfAllPackageItemsFailed(packageId, packageStatus, success, failed);

    return {
      packageId,
      status: packageStatus,
      success,
      failed,
      items: itemResults,
    };
  }

  /** @private Validasi dependency + extras package handler. */
  _assertPackageOutcomeReady(extras) {
    if (!this.packageRepository) {
      throw CommonError.InternalServerError(
        "packageRepository belum di-inject di SigningOutcomeHandlers; package handler tidak bisa jalan.",
      );
    }
    if (typeof extras.runWorker !== "function") {
      throw CommonError.InternalServerError(
        "extras.runWorker wajib disediakan untuk package outcome handler.",
      );
    }
  }

  /** @private Parse + validasi payload package. @returns {{payload, items, packageId}} */
  _parsePackageOutcomePayload(job) {
    const payload = job.payloadJson || {};
    const items = Array.isArray(payload.items) ? payload.items : [];
    const packageId = job.packageId || payload.packageId;
    if (!packageId) {
      throw CommonError.BadRequest("job.packageId / payload.packageId wajib untuk package signing.");
    }
    if (items.length === 0) {
      throw CommonError.BadRequest("payload.items kosong; tidak ada dokumen untuk diproses.");
    }
    return { payload, items, packageId };
  }

  /** @private Deterministic storage keys per item. */
  _buildPackageItemStorageKeys(job, documentId) {
    return {
      signedPdfKey: `signed-documents/${job.userId}/jobs/${job.id}/${documentId}.pdf`,
      auditTrailKey: `audit-trails/${job.userId}/jobs/${job.id}/${documentId}.pdf`,
    };
  }

  /**
   * @private
   * Idempotent skip: dokumen sudah completed dari run sebelumnya.
   * @returns {Promise<boolean>} true bila item di-skip.
   */
  async _skipCompletedPackageItemIfNeeded(documentId, success, itemResults) {
    const docNow = await this.documentRepository.findByIdSimple(documentId);
    if (docNow && docNow.status === "completed") {
      success.push(documentId);
      itemResults.push({ documentId, alreadySigned: true });
      return true;
    }
    return false;
  }

  /** @private Run worker thread untuk satu item. */
  async _runPackageItemWorker(runWorker, job, item, storageKeys) {
    let sourceVersion = item.sourceVersion || null;
    if (
      !sourceVersion &&
      item.documentVersionId &&
      typeof this.versionRepository?.findForPdfGeneration === "function"
    ) {
      sourceVersion = await this.versionRepository.findForPdfGeneration(item.documentVersionId);
    }

    return runWorker(
      {
        documentVersionId: item.documentVersionId,
        signaturesToEmbed: item.signatures || [],
        options: item.options || {},
        storageKeys,
        ...(sourceVersion ? { sourceVersion } : {}),
      },
      { jobId: `${job.id}:${item.documentId}` },
    );
  }

  /** @private Atomic finalize per item (DocumentVersion + PackageDocument + Document + PackageSignature). */
  async _finalizePackageItem({ packageId, item, job, itemResult }) {
    const signatureIds = Array.isArray(item.signatures)
      ? item.signatures.map((s) => s.id).filter(Boolean)
      : [];
    if (item.firstSignatureId && !signatureIds.includes(item.firstSignatureId)) {
      signatureIds.unshift(item.firstSignatureId);
    }

    await this.packageRepository.finalizePackageItemDb({
      packageId,
      documentId: item.documentId,
      oldVersionId: item.documentVersionId,
      packageDocumentId: item.packageDocumentId,
      newVersionData: {
        userId: job.userId,
        url: itemResult.publicUrl,
        hash: itemResult.signedFileHash,
        signedFileHash: itemResult.signedFileHash,
        auditTrailUrl: itemResult.auditTrailUrl || null,
      },
      signedFileUrl: itemResult.publicUrl,
      accessCode: itemResult.accessCode || null,
      signatureIds,
    });
  }

  /** @private Pasang accessCode ke first signature item (best-effort). */
  async _updatePackageItemAccessCode(item, itemResult) {
    if (!itemResult.accessCode || !item.firstSignatureId || !this.packageRepository.updateSignature) return;
    try {
      await this.packageRepository.updateSignature(item.firstSignatureId, {
        accessCode: itemResult.accessCode,
      });
    } catch (err) {
      logger.warn(
        `[outcome.package] gagal update accessCode signature ${item.firstSignatureId}: ${err.message}`,
      );
    }
  }

  /** @private Catat item sukses. */
  _recordPackageItemSuccess({ success, itemResults, documentId, itemResult, storageKeys }) {
    success.push(documentId);
    itemResults.push({
      documentId,
      publicUrl: itemResult.publicUrl,
      signedFileHash: itemResult.signedFileHash,
      accessCode: itemResult.accessCode || null,
      auditTrailUrl: itemResult.auditTrailUrl || null,
      signedPdfKey: storageKeys.signedPdfKey,
      auditTrailKey: storageKeys.auditTrailKey,
    });
  }

  /**
   * @private
   * Item error transient → update package status partial_failure, invalidate
   * cache, lalu throw supaya processor requeue seluruh job. Permanent → no-op
   * (caller akan record permanent failure).
   */
  async _handlePackageItemTransientFailure({ job, packageId, documentId, err, success, failed, itemResults }) {
    const mapped = mapWorkerError(err);
    logger.warn(
      `[outcome.package] item gagal jobId=${job.id} documentId=${documentId} code=${mapped.errorCode} transient=${mapped.transient}: ${err.message}`,
    );

    if (!mapped.transient) return;

    // Transient per-item → throw supaya processor requeue seluruh job.
    // Sukses sebelumnya tetap tersimpan (Document.status=completed)
    // dan di retry akan di-skip via idempotent guard di awal loop.
    //
    // Update package status SEBELUM throw supaya UI tidak melihat
    // package stuck di `draft`/`processing` ketika sebagian
    // dokumen sudah completed. Status awal kita pasang
    // `partial_failure` untuk merepresentasikan fakta sekarang;
    // saat retry job sukses memproses sisa item, status akan
    // di-update lagi ke `completed` di akhir loop.
    if (success.length > 0 && this.packageRepository?.updatePackageStatus) {
      try {
        await this.packageRepository.updatePackageStatus(packageId, "partial_failure");
      } catch (psErr) {
        logger.warn(
          `[outcome.package] gagal update package status pre-throw ${packageId}: ${psErr.message}`,
        );
      }
      // Cache invalidation pre-throw juga: tail-of-loop tidak akan
      // tercapai karena throw, jadi list cache harus dibersihkan
      // di sini supaya UI lihat partial_failure tanpa nunggu TTL.
      await invalidateAffectedCaches({ userId: job.userId, isPackage: true });
    }

    const transientErr = new Error(
      `Item paket gagal transient: ${documentId} (${mapped.errorCode}): ${err.message}`,
    );
    transientErr.code = mapped.errorCode;
    // Tandai supaya processor klasifikasi sebagai transient.
    transientErr.transient = true;
    // Lampirkan partial result untuk debug.
    transientErr.packageResult = {
      packageId,
      status: "partial_failure",
      success,
      failed: [...failed, { documentId, error: err.message }],
      items: itemResults,
    };
    throw transientErr;
  }

  /** @private Catat item permanent failure (lanjut item berikutnya). */
  _recordPackageItemPermanentFailure({ failed, itemResults, documentId, err }) {
    const mapped = mapWorkerError(err);
    failed.push({
      documentId,
      error: err.message,
      errorCode: mapped.errorCode,
    });
    itemResults.push({ documentId, error: err.message, errorCode: mapped.errorCode });
  }

  /** @private Update status package + audit + cache invalidation (best-effort). */
  async _finalizePackageOutcomeStatus(job, packageId, packageStatus, success, failed) {
    try {
      await this.packageRepository.updatePackageStatus(packageId, packageStatus);
    } catch (err) {
      logger.warn(`[outcome.package] gagal update package status ${packageId}: ${err.message}`);
    }

    // Audit log (best-effort).
    if (this.auditService?.log) {
      try {
        await this.auditService.log(
          "SIGN_PACKAGE",
          job.userId,
          packageId,
          `Bulk signing paket via SigningJob: ${success.length} sukses, ${failed.length} gagal.`,
        );
      } catch (err) {
        logger.warn(`[outcome.package] audit log gagal: ${err.message}`);
      }
    }

    // Cache invalidation list paket + dokumen turunan.
    await invalidateAffectedCaches({ userId: job.userId, isPackage: true });
  }

  /**
   * @private
   * Hard fail kalau SEMUA item gagal — jangan tandai job completed.
   * Processor akan classify error ini transient/permanent (umumnya
   * permanent karena ini bisnis error, bukan transient infra).
   */
  _throwIfAllPackageItemsFailed(packageId, packageStatus, success, failed) {
    if (success.length === 0 && failed.length > 0) {
      const err = new Error(
        `Semua item paket gagal di-sign: ${failed.map((f) => f.documentId).join(", ")}`,
      );
      err.code = "PACKAGE_ALL_ITEMS_FAILED";
      err.packageResult = { packageId, status: packageStatus, success, failed };
      throw err;
    }
  }
}

export default SigningOutcomeHandlers;
