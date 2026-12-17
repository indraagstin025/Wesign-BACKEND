import CommonError from "../../errors/CommonError.js";
import logger from "../../utils/logger.js";
import { mapWorkerError } from "../../errors/workerErrorMapper.js";
import { invalidateAffectedCaches } from "./outcomeCacheHelper.js";

export class PackageOutcomeHandler {
  constructor({ versionRepository, documentRepository, packageRepository = null, auditService = null }) {
    this.versionRepository = versionRepository;
    this.documentRepository = documentRepository;
    this.packageRepository = packageRepository;
    this.auditService = auditService;
  }

  async execute(job, extras = {}) {
    this._assertReady(extras);
    const runWorker = extras.runWorker;
    const { items, packageId } = this._parsePayload(job);

    const success = [];
    const failed = [];
    const itemResults = [];

    for (const item of items) {
      const documentId = item.documentId;
      try {
        if (await this._skipCompletedItemIfNeeded(documentId, success, itemResults)) {
          continue;
        }

        const storageKeys = this._buildItemStorageKeys(job, documentId);
        const itemResult = await this._runItemWorker(runWorker, job, item, storageKeys);

        await this._finalizeItem({ packageId, item, job, itemResult });
        await this._updateItemAccessCode(item, itemResult);

        this._recordItemSuccess({ success, itemResults, documentId, itemResult, storageKeys });
      } catch (err) {
        await this._handleTransientFailure({ job, packageId, documentId, err, success, failed, itemResults });
        this._recordPermanentFailure({ failed, itemResults, documentId, err });
      }
    }

    const packageStatus = failed.length === 0 ? "completed" : "partial_failure";
    await this._finalizeStatus(job, packageId, packageStatus, success, failed);
    this._throwIfAllFailed(packageId, packageStatus, success, failed);

    return {
      packageId,
      status: packageStatus,
      success,
      failed,
      items: itemResults,
    };
  }

  _assertReady(extras) {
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

  _parsePayload(job) {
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

  _buildItemStorageKeys(job, documentId) {
    return {
      signedPdfKey: `signed-documents/${job.userId}/jobs/${job.id}/${documentId}.pdf`,
      auditTrailKey: `audit-trails/${job.userId}/jobs/${job.id}/${documentId}.pdf`,
    };
  }

  async _skipCompletedItemIfNeeded(documentId, success, itemResults) {
    const docNow = await this.documentRepository.findByIdSimple(documentId);
    if (docNow && docNow.status === "completed") {
      success.push(documentId);
      itemResults.push({ documentId, alreadySigned: true });
      return true;
    }
    return false;
  }

  async _runItemWorker(runWorker, job, item, storageKeys) {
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

  async _finalizeItem({ packageId, item, job, itemResult }) {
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

  async _updateItemAccessCode(item, itemResult) {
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

  _recordItemSuccess({ success, itemResults, documentId, itemResult, storageKeys }) {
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

  async _handleTransientFailure({ job, packageId, documentId, err, success, failed, itemResults }) {
    const mapped = mapWorkerError(err);
    logger.warn(
      `[outcome.package] item gagal jobId=${job.id} documentId=${documentId} code=${mapped.errorCode} transient=${mapped.transient}: ${err.message}`,
    );

    if (!mapped.transient) return;

    if (success.length > 0 && this.packageRepository?.updatePackageStatus) {
      try {
        await this.packageRepository.updatePackageStatus(packageId, "partial_failure");
      } catch (psErr) {
        logger.warn(
          `[outcome.package] gagal update package status pre-throw ${packageId}: ${psErr.message}`,
        );
      }
      await invalidateAffectedCaches({ userId: job.userId, isPackage: true });
    }

    const transientErr = new Error(
      `Item paket gagal transient: ${documentId} (${mapped.errorCode}): ${err.message}`,
    );
    transientErr.code = mapped.errorCode;
    transientErr.transient = true;
    transientErr.packageResult = {
      packageId,
      status: "partial_failure",
      success,
      failed: [...failed, { documentId, error: err.message }],
      items: itemResults,
    };
    throw transientErr;
  }

  _recordPermanentFailure({ failed, itemResults, documentId, err }) {
    const mapped = mapWorkerError(err);
    failed.push({
      documentId,
      error: err.message,
      errorCode: mapped.errorCode,
    });
    itemResults.push({ documentId, error: err.message, errorCode: mapped.errorCode });
  }

  async _finalizeStatus(job, packageId, packageStatus, success, failed) {
    try {
      await this.packageRepository.updatePackageStatus(packageId, packageStatus);
    } catch (err) {
      logger.warn(`[outcome.package] gagal update package status ${packageId}: ${err.message}`);
    }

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

    await invalidateAffectedCaches({ userId: job.userId, isPackage: true });
  }

  _throwIfAllFailed(packageId, packageStatus, success, failed) {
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
