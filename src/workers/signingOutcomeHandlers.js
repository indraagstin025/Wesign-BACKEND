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

/**
 * @param {object} deps
 * @param {object} deps.versionRepository
 * @param {object} deps.documentRepository
 * @param {object} deps.signatureRepository - PrismaSignatureRepository (untuk personal accessCode update).
 * @param {object} [deps.groupSignatureRepository] - Untuk attach accessCode di group_finalize outcome.
 * @param {object} [deps.auditService]      - Optional; bila ada, log SIGN_DOCUMENT_PERSONAL/GROUP.
 */
export class SigningOutcomeHandlers {
  constructor({
    versionRepository,
    documentRepository,
    signatureRepository,
    groupSignatureRepository = null,
    auditService = null,
  }) {
    if (!versionRepository) throw CommonError.InternalServerError("versionRepository wajib.");
    if (!documentRepository) throw CommonError.InternalServerError("documentRepository wajib.");
    this.versionRepository = versionRepository;
    this.documentRepository = documentRepository;
    this.signatureRepository = signatureRepository || null;
    this.groupSignatureRepository = groupSignatureRepository || null;
    this.auditService = auditService;
  }

  /**
   * Dispatcher utama. Processor cukup memanggil method ini.
   *
   * @param {object} job - Job row hasil claim.
   * @param {object} workerResult - { publicUrl, accessCode, signedFileHash, auditTrailUrl }.
   * @returns {Promise<object>} resultJson final yang akan disimpan job-row.
   */
  async handle(job, workerResult) {
    switch (job.type) {
      case "personal":
        return this._handlePersonal(job, workerResult);
      case "group_finalize":
        return this._handleGroupFinalize(job, workerResult);
      case "package":
        return this._handlePackage(job, workerResult);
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
    const previousResult = job.resultJson || {};
    const documentVersionId = payload.documentVersionId;
    const firstSignatureId = payload.firstSignatureId || null;

    if (!documentVersionId) {
      throw CommonError.BadRequest("payload.documentVersionId wajib untuk personal signing.");
    }
    if (!workerResult?.signedFileHash) {
      throw CommonError.InternalServerError("workerResult.signedFileHash wajib.");
    }

    // 1. Idempotent guard via resultJson.versionId (markCompleted sukses
    //    dari run sebelumnya tidak terjadi, tapi versi mungkin sudah dibuat).
    if (previousResult.versionId) {
      const existing = await this.versionRepository.findMetadataById(previousResult.versionId);
      if (existing) {
        return this._buildPersonalResult({ workerResult, payload, version: existing });
      }
    }

    // 2. Idempotent guard via signedFileHash unique. Kalau hash sudah
    //    pernah jadi version (artinya retry attempt sebelumnya commit DB),
    //    reuse.
    const existingVersion = await this.versionRepository.findBySignedFileHash?.(
      workerResult.signedFileHash,
    );
    if (existingVersion) {
      logger.info(
        `[outcome.personal] reuse existing version by signedFileHash jobId=${job.id} versionId=${existingVersion.id}`,
      );
      return this._buildPersonalResult({
        workerResult,
        payload,
        version: existingVersion,
      });
    }

    // 3. Buat DocumentVersion baru.
    const versionData = await this.versionRepository.findMetadataById(documentVersionId);
    if (!versionData) {
      throw CommonError.NotFound(`DocumentVersion ${documentVersionId} tidak ditemukan.`);
    }

    const newVersion = await this.versionRepository.create({
      documentId: versionData.documentId,
      userId: job.userId,
      url: workerResult.publicUrl,
      hash: workerResult.signedFileHash,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
    });

    // 4. Pasang accessCode ke signature pertama (bila ada).
    if (workerResult.accessCode && firstSignatureId && this.signatureRepository?.update) {
      try {
        await this.signatureRepository.update(firstSignatureId, {
          accessCode: workerResult.accessCode,
        });
      } catch (err) {
        logger.warn(
          `[outcome.personal] gagal update accessCode signature ${firstSignatureId}: ${err.message}`,
        );
      }
    }

    // 5. Update Document.
    await this.documentRepository.update(versionData.documentId, {
      currentVersionId: newVersion.id,
      status: "completed",
      signedFileUrl: workerResult.publicUrl,
    });

    // 6. Audit (best-effort).
    if (this.auditService?.log) {
      try {
        await this.auditService.log(
          "SIGN_DOCUMENT_PERSONAL",
          job.userId,
          versionData.documentId,
          "Membubuhkan tanda tangan mandiri (via SigningJob).",
        );
      } catch (err) {
        logger.warn(`[outcome.personal] audit log gagal: ${err.message}`);
      }
    }

    return this._buildPersonalResult({ workerResult, payload, version: newVersion });
  }

  _buildPersonalResult({ workerResult, payload, version }) {
    return {
      publicUrl: workerResult.publicUrl,
      accessCode: workerResult.accessCode || null,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
      signedPdfKey: workerResult.signedPdfKey || null,
      auditTrailKey: workerResult.auditTrailKey || null,
      documentId: version.documentId,
      versionId: version.id,
      documentVersionId: payload.documentVersionId || null,
    };
  }

  // ─── Group finalize / Package ────────────────────────────────────────

  async _handleGroupFinalize(job, workerResult) {
    const payload = job.payloadJson || {};
    const previousResult = job.resultJson || {};
    const documentVersionId = payload.documentVersionId;
    const firstSignatureId = payload.firstSignatureId || null;

    if (!job.documentId) {
      throw CommonError.BadRequest("job.documentId wajib untuk group_finalize.");
    }
    if (!documentVersionId) {
      throw CommonError.BadRequest("payload.documentVersionId wajib untuk group_finalize.");
    }
    if (!workerResult?.signedFileHash) {
      throw CommonError.InternalServerError("workerResult.signedFileHash wajib.");
    }

    // 1. Idempotent guard via resultJson.versionId.
    if (previousResult.versionId) {
      const existing = await this.versionRepository.findMetadataById(previousResult.versionId);
      if (existing) {
        return this._buildGroupFinalizeResult({ workerResult, payload, version: existing, job });
      }
    }

    // 2. Idempotent guard via signedFileHash.
    const existingVersion = await this.versionRepository.findBySignedFileHash?.(
      workerResult.signedFileHash,
    );
    if (existingVersion) {
      logger.info(
        `[outcome.group_finalize] reuse existing version by signedFileHash jobId=${job.id} versionId=${existingVersion.id}`,
      );
      return this._buildGroupFinalizeResult({
        workerResult,
        payload,
        version: existingVersion,
        job,
      });
    }

    // 3. Buat DocumentVersion baru.
    const newVersion = await this.versionRepository.create({
      documentId: job.documentId,
      userId: job.userId,
      url: workerResult.publicUrl,
      hash: workerResult.signedFileHash,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
    });

    // 4. Pasang accessCode ke first group signature (bila ada).
    if (workerResult.accessCode && firstSignatureId && this.groupSignatureRepository?.update) {
      try {
        await this.groupSignatureRepository.update(firstSignatureId, {
          accessCode: workerResult.accessCode,
        });
      } catch (err) {
        logger.warn(
          `[outcome.group_finalize] gagal update accessCode signature ${firstSignatureId}: ${err.message}`,
        );
      }
    }

    // 5. Update Document → status COMPLETED.
    await this.documentRepository.update(job.documentId, {
      currentVersionId: newVersion.id,
      status: "completed",
      signedFileUrl: workerResult.publicUrl,
    });

    // 6. Audit log (best-effort).
    if (this.auditService?.log) {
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

    return this._buildGroupFinalizeResult({ workerResult, payload, version: newVersion, job });
  }

  _buildGroupFinalizeResult({ workerResult, payload, version, job }) {
    return {
      publicUrl: workerResult.publicUrl,
      accessCode: workerResult.accessCode || null,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
      signedPdfKey: workerResult.signedPdfKey || null,
      auditTrailKey: workerResult.auditTrailKey || null,
      documentId: job.documentId,
      groupId: job.groupId,
      versionId: version.id,
      documentVersionId: payload.documentVersionId || null,
    };
  }

  // ─── Package ─────────────────────────────────────────────────────────

  async _handlePackage(_job, _workerResult) {
    throw CommonError.BadRequest(
      "Outcome handler untuk package belum diimplementasi (Phase 4d).",
    );
  }
}

export default SigningOutcomeHandlers;
