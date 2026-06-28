import { loadJobOrThrow, assertReadAccess, toPublicShape } from './SigningJobHelper.js';

export class SigningJobQueryUseCases {
  constructor(signingJobRepository, groupMemberRepository) {
    this.repo = signingJobRepository;
    this.groupMemberRepository = groupMemberRepository;
  }

  async getJobStatus(jobId, authContext) {
    const job = await loadJobOrThrow(this.repo, jobId);
    await assertReadAccess(job, authContext, this.groupMemberRepository);
    return toPublicShape(job);
  }

  async findByIdempotencyKey(userId, idempotencyKey) {
    if (!userId || !idempotencyKey) return null;
    return this.repo.findByUserAndIdempotencyKey(userId, idempotencyKey);
  }
}
