import CommonError from "../../errors/CommonError.js";
import logger from "../../utils/logger.js";
import { invalidateAffectedCaches, buildSignedOutcomeResult } from "./outcomeCacheHelper.js";

export class PersonalOutcomeHandler {
  constructor({ versionRepository, documentRepository, signatureRepository = null, auditService = null }) {
    this.versionRepository = versionRepository;
    this.documentRepository = documentRepository;
    this.signatureRepository = signatureRepository;
    this.auditService = auditService;
  }

  async execute(job, workerResult) {
    const payload = job.payloadJson || {};
    const documentVersionId = payload.documentVersionId;
    const firstSignatureId = payload.firstSignatureId || null;

    this._assertPayload(payload, workerResult);

    const reusePrev = await this._reuseFromPreviousResult(job, workerResult, payload);
    if (reusePrev) return reusePrev;

    const { result: reuseCompleted, sourceVersion } =
      await this._reuseFromCompletedDocument(job, documentVersionId, workerResult, payload);
    if (reuseCompleted) return reuseCompleted;

    const reuseHash = await this._reuseFromSignedHash(job, workerResult, payload);
    if (reuseHash) return reuseHash;

    const newVersion = await this.versionRepository.create({
      documentId: sourceVersion.documentId,
      userId: job.userId,
      url: workerResult.publicUrl,
      hash: workerResult.signedFileHash,
      signedFileHash: workerResult.signedFileHash,
      auditTrailUrl: workerResult.auditTrailUrl || null,
    });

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
      await this._updateAccessCode(firstSignatureId, workerResult.accessCode);
    }

    await this.documentRepository.update(sourceVersion.documentId, {
      currentVersionId: newVersion.id,
      status: "completed",
      signedFileUrl: workerResult.publicUrl,
    });

    await this._auditOutcome(job, sourceVersion);
    await invalidateAffectedCaches({ userId: job.userId });

    return buildSignedOutcomeResult({
      workerResult,
      payload,
      version: newVersion,
      extraFields: { documentId: newVersion.documentId },
    });
  }

  _assertPayload(payload, workerResult) {
    if (!payload.documentVersionId) {
      throw CommonError.BadRequest("payload.documentVersionId wajib untuk personal signing.");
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

    const accessCode = await this._loadAccessCode(existing.documentId);
    return buildSignedOutcomeResult({
      workerResult,
      payload,
      version: existing,
      accessCodeOverride: accessCode,
      extraFields: { documentId: existing.documentId },
    });
  }

  async _reuseFromCompletedDocument(job, documentVersionId, workerResult, payload) {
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
        const accessCode = await this._loadAccessCode(finalVersion.documentId);
        return {
          result: buildSignedOutcomeResult({
            workerResult,
            payload,
            version: finalVersion,
            accessCodeOverride: accessCode,
            extraFields: { documentId: finalVersion.documentId },
          }),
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

  async _reuseFromSignedHash(job, workerResult, payload) {
    const existingVersion = await this.versionRepository.findBySignedFileHash?.(workerResult.signedFileHash);
    if (!existingVersion) return null;

    logger.info(
      `[outcome.personal] reuse existing version by signedFileHash jobId=${job.id} versionId=${existingVersion.id}`,
    );
    const accessCode = await this._loadAccessCode(existingVersion.documentId);
    return buildSignedOutcomeResult({
      workerResult,
      payload,
      version: existingVersion,
      accessCodeOverride: accessCode,
      extraFields: { documentId: existingVersion.documentId },
    });
  }

  async _updateAccessCode(firstSignatureId, accessCode) {
    if (!accessCode || !firstSignatureId || !this.signatureRepository?.update) return;
    try {
      await this.signatureRepository.update(firstSignatureId, { accessCode });
    } catch (err) {
      logger.warn(`[outcome.personal] gagal update accessCode signature ${firstSignatureId}: ${err.message}`);
    }
  }

  async _auditOutcome(job, sourceVersion) {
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

  async _loadAccessCode(documentId) {
    if (!this.signatureRepository?.findFinalAccessCodeByDocumentId) return null;
    try {
      return await this.signatureRepository.findFinalAccessCodeByDocumentId(documentId);
    } catch (err) {
      logger.warn(`[outcome.personal] gagal load accessCode untuk doc ${documentId}: ${err.message}`);
      return null;
    }
  }
}
