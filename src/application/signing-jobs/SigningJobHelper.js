import CommonError from '../../errors/CommonError.js';

export const RETRYABLE_ERROR_CODES = new Set([
  'BACKBLAZE_TIMEOUT',
  'BACKBLAZE_DNS_ERROR',
  'DATABASE_TIMEOUT',
  'WORKER_TIMEOUT',
  'WORKER_CRASH',
]);

export function sanitizeJobErrorMessage(rawMessage) {
  if (!rawMessage) return null;
  // Pangkas stack/path internal agar tidak terekspos pada endpoint polling job (`PA-02`).
  return String(rawMessage)
    .replace(/(?:\/[\w.-]+)+|(?:[A-Za-z]:\\[\w\\.-]+)/g, '[path]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

export async function loadJobOrThrow(repo, jobId) {
  if (!jobId) throw CommonError.BadRequest('jobId wajib diisi.');
  const job = await repo.findById(jobId);
  if (!job) throw CommonError.NotFound('Signing job tidak ditemukan.');
  return job;
}

export async function assertReadAccess(job, authContext, groupMemberRepo) {
  if (!authContext || !authContext.id) {
    throw CommonError.Unauthorized('User belum terautentikasi.');
  }

  if (authContext.role === 'super_admin') return;
  if (job.userId === authContext.id) return;

  if (job.type === 'group_finalize' && job.groupId != null) {
    const member = await groupMemberRepo.findByGroupAndUser(job.groupId, authContext.id);
    if (member && member.role === 'admin_group') {
      return;
    }
  }

  throw CommonError.Forbidden('Anda tidak memiliki akses ke job ini.');
}

export function assertOwnerOrSuperAdmin(job, authContext, action) {
  if (!authContext || !authContext.id) {
    throw CommonError.Unauthorized('User belum terautentikasi.');
  }
  if (authContext.role === 'super_admin') return;
  if (job.userId === authContext.id) return;
  throw CommonError.Forbidden(`Anda tidak memiliki akses untuk ${action} job ini.`);
}

export function toIso(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function toPublicShape(job) {
  const errorCode = job.errorCode || null;
  const retryable = job.status === 'failed' && errorCode != null
    ? RETRYABLE_ERROR_CODES.has(errorCode)
    : false;

  return {
    id: job.id,
    type: job.type,
    status: job.status,
    progress: job.progress ?? 0,
    result: job.status === 'completed' ? job.resultJson || null : null,
    errorCode,
    errorMessage: sanitizeJobErrorMessage(job.errorMessage),
    retryable,
    attemptCount: job.attemptCount ?? 0,
    createdAt: toIso(job.createdAt),
    startedAt: toIso(job.startedAt),
    completedAt: toIso(job.completedAt),
  };
}
