import CommonError from '../errors/CommonError.js';
import { SigningJobUseCases } from '../application/signing-jobs/SigningJobUseCases.js';

export class SigningJobService {
  constructor(deps) {
    if (!deps || !deps.signingJobRepository) {
      throw CommonError.InternalServerError(
        "SigningJobService: 'signingJobRepository' tidak disediakan."
      );
    }
    if (!deps.groupMemberRepository) {
      throw CommonError.InternalServerError(
        "SigningJobService: 'groupMemberRepository' tidak disediakan."
      );
    }

    this.useCases = new SigningJobUseCases(deps);
  }

  async getJobStatus(jobId, authContext) {
    return this.useCases.getJobStatus(jobId, authContext);
  }

  async retryJob(jobId, authContext) {
    return this.useCases.retryJob(jobId, authContext);
  }

  async cancelJob(jobId, authContext) {
    return this.useCases.cancelJob(jobId, authContext);
  }

  async enqueueJob(params) {
    return this.useCases.enqueueJob(params);
  }

  async findByIdempotencyKey(userId, idempotencyKey) {
    return this.useCases.findByIdempotencyKey(userId, idempotencyKey);
  }
}

export default SigningJobService;
