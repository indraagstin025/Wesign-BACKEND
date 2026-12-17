import CommonError from "../../errors/CommonError.js";
import logger from "../../utils/logger.js";
import { invalidateAffectedCaches, buildSignedOutcomeResult } from "./outcomeCacheHelper.js";

export class GroupFinalizeOutcomeHandler {
  constructor({
    versionRepository,
    documentRepository,
    groupSignatureRepository = null,
    groupDocumentWorkflowRepository = null,
    auditService = null,
  }) {
    this.versionRepository = versionRepository;
    this.documentRepository = documentRepository;
    this.groupSignatureRepository = groupSignatureRepository;
    this.groupDocumentWorkflowRepository = groupDocumentWorkflowRepository;
    this.auditService = auditService;
  }

  async execute(job, workerResult) {
    const payload = job.payloadJson || {};
    const documentVersionId = payload.documentVersionId;
    const firstSignatureId = payload.firstSignatureId || null;

    this._assertPayload(job, payload, workerResult);

    const reusePrev = await this._reuseFromPreviousResult(job, workerResult, payload);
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

      await this._auditOutcome(job);
      await invalidateAffectedCaches({ userId: job.userId, groupId: job.groupId });

      return buildSignedOutcomeResult({
        workerResult,
        payload,
        version: outcome.version,
        accessCodeOverride: outcome.accessCode,
        extraFields: { documentId: job.documentId, groupId: job.groupId },
      });
    }

    const reuseCompleted = await this._reuseFromCompletedDocument(job, documentVersionId, workerResult, payload);
    if (reuseCompleted) return reuseCompleted;

    const reuseHash = await this._reuseFromSignedHash(job, workerResult, payload);
    if (reuseHash) return reuseHash;

    const newVersion = await this.versionRepository.create({
      documentId: job.documentId,
      userId: job.userId,
      url: workerResult.publicUrl,
      hash: workerResult.signedFileHash,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
    });

    if (typeof this.groupSignatureRepository?.rebindVersionSignatures === "function") {
      await this.groupSignatureRepository.rebindVersionSignatures(documentVersionId, newVersion.id, {
        accessCode: workerResult.accessCode || null,
      });
    } else {
      await this._updateAccessCode(firstSignatureId, workerResult.accessCode);
    }

    await this.documentRepository.update(job.documentId, {
      currentVersionId: newVersion.id,
      status: "completed",
      signedFileUrl: workerResult.publicUrl,
    });

    await this._auditOutcome(job);
    await invalidateAffectedCaches({ userId: job.userId, groupId: job.groupId });

    return buildSignedOutcomeResult({
      workerResult,
      payload,
      version: newVersion,
      extraFields: { documentId: job.documentId, groupId: job.groupId },
    });
  }

  _assertPayload(job, payload, workerResult) {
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

  async _reuseFromPreviousResult(job, workerResult, payload) {
    const previousResult = job.resultJson || {};
    if (!previousResult.versionId) return null;

    const existing = await this.versionRepository.findMetadataById(previousResult.versionId);
    if (!existing) return null;

    const accessCode = await this._loadAccessCode(job.documentId);
    return buildSignedOutcomeResult({
      workerResult,
      payload,
      version: existing,
      accessCodeOverride: accessCode,
      extraFields: { documentId: job.documentId, groupId: job.groupId },
    });
  }

  async _reuseFromCompletedDocument(job, documentVersionId, workerResult, payload) {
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
        const accessCode = await this._loadAccessCode(job.documentId);
        return buildSignedOutcomeResult({
          workerResult,
          payload,
          version: finalVersion,
          accessCodeOverride: accessCode,
          extraFields: { documentId: job.documentId, groupId: job.groupId },
        });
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

  async _reuseFromSignedHash(job, workerResult, payload) {
    const existingVersion = await this.versionRepository.findBySignedFileHash?.(workerResult.signedFileHash);
    if (!existingVersion) return null;

    logger.info(
      `[outcome.group_finalize] reuse existing version by signedFileHash jobId=${job.id} versionId=${existingVersion.id}`,
    );
    const accessCode = await this._loadAccessCode(job.documentId);
    return buildSignedOutcomeResult({
      workerResult,
      payload,
      version: existingVersion,
      accessCodeOverride: accessCode,
      extraFields: { documentId: job.documentId, groupId: job.groupId },
    });
  }

  async _updateAccessCode(firstSignatureId, accessCode) {
    if (!accessCode || !firstSignatureId || !this.groupSignatureRepository?.update) return;
    try {
      await this.groupSignatureRepository.update(firstSignatureId, { accessCode });
    } catch (err) {
      logger.warn(
        `[outcome.group_finalize] gagal update accessCode signature ${firstSignatureId}: ${err.message}`,
      );
    }
  }

  async _auditOutcome(job) {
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

  async _loadAccessCode(documentId) {
    if (!this.groupSignatureRepository?.findFinalAccessCodeByDocumentId) return null;
    try {
      return await this.groupSignatureRepository.findFinalAccessCodeByDocumentId(documentId);
    } catch (err) {
      logger.warn(`[outcome.group_finalize] gagal load accessCode untuk doc ${documentId}: ${err.message}`);
      return null;
    }
  }
}
