import { SigningJobCommandUseCases } from './SigningJobCommandUseCases.js';
import { SigningJobQueryUseCases } from './SigningJobQueryUseCases.js';

export class SigningJobUseCases {
  constructor(deps) {
    this.commands = new SigningJobCommandUseCases(deps.signingJobRepository, deps.groupMemberRepository);
    this.queries = new SigningJobQueryUseCases(deps.signingJobRepository, deps.groupMemberRepository);
  }

  // --- Commands ---
  async retryJob(jobId, authContext) {
    return this.commands.retryJob(jobId, authContext);
  }

  async cancelJob(jobId, authContext) {
    return this.commands.cancelJob(jobId, authContext);
  }

  async enqueueJob(params) {
    return this.commands.enqueueJob(params);
  }

  // --- Queries ---
  async getJobStatus(jobId, authContext) {
    return this.queries.getJobStatus(jobId, authContext);
  }

  async findByIdempotencyKey(userId, idempotencyKey) {
    return this.queries.findByIdempotencyKey(userId, idempotencyKey);
  }
}
