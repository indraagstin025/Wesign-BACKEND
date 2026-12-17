import CommonError from '../../errors/CommonError.js';
import logger from '../../utils/logger.js';
import { buildPayloadFingerprint } from '../../utils/idempotencyFingerprint.js';
import {
  RETRYABLE_ERROR_CODES,
  loadJobOrThrow,
  assertOwnerOrSuperAdmin,
  toPublicShape,
} from './SigningJobHelper.js';

export class SigningJobCommandUseCases {
  constructor(signingJobRepository, groupMemberRepository) {
    this.repo = signingJobRepository;
    this.groupMemberRepository = groupMemberRepository;
  }

  async retryJob(jobId, authContext) {
    const job = await loadJobOrThrow(this.repo, jobId);
    assertOwnerOrSuperAdmin(job, authContext, 'retry');

    if (job.status !== 'failed') {
      throw CommonError.Conflict(
        `Hanya job berstatus 'failed' yang dapat di-retry. Status saat ini: '${job.status}'.`
      );
    }

    if (job.errorCode && !RETRYABLE_ERROR_CODES.has(job.errorCode)) {
      throw CommonError.Conflict(
        `Job gagal permanen dengan kode '${job.errorCode}' dan tidak dapat di-retry ulang.`
      );
    }

    const updated = await this.repo.manualRetry(jobId);
    if (!updated) {
      throw CommonError.Conflict("Job tidak lagi dalam status 'failed'.");
    }
    const fresh = await this.repo.findById(jobId);
    logger.info(
      `[SigningJob] manual retry oleh actor=${authContext.id} role=${authContext.role} jobId=${jobId} type=${fresh?.type} errorCode=${job.errorCode || 'none'}`
    );
    return toPublicShape(fresh);
  }

  async cancelJob(jobId, authContext) {
    const job = await loadJobOrThrow(this.repo, jobId);
    assertOwnerOrSuperAdmin(job, authContext, 'cancel');

    if (job.status !== 'queued') {
      throw CommonError.Conflict(
        `Hanya job berstatus 'queued' yang dapat di-cancel. Status saat ini: '${job.status}'.`
      );
    }

    const updated = await this.repo.cancelQueued(jobId);
    if (!updated) {
      throw CommonError.Conflict("Job sudah berubah status sebelum cancel diproses.");
    }
    const fresh = await this.repo.findById(jobId);
    logger.info(
      `[SigningJob] cancel oleh user=${authContext.id} jobId=${jobId} type=${fresh?.type}`
    );
    return toPublicShape(fresh);
  }

  async enqueueJob(params) {
    const fingerprint = buildPayloadFingerprint({
      type: params.type,
      payload: params.payloadJson || {},
      scope: {
        documentId: params.documentId || null,
        groupId: params.groupId ?? null,
        packageId: params.packageId || null,
      },
    });

    const { job, reused } = await this.repo.createOrReuseJob({
      ...params,
      payloadFingerprint: fingerprint,
    });

    if (reused) {
      logger.info(
        `[SigningJob] reuse existing job idempotencyKey=${params.idempotencyKey} jobId=${job.id} userId=${params.userId}`
      );
    } else {
      logger.info(
        `[SigningJob] enqueue jobId=${job.id} type=${job.type} userId=${job.userId}`
      );
    }
    return { jobId: job.id, status: job.status, reused };
  }
}
