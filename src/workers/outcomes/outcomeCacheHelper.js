import logger from "../../utils/logger.js";
import { invalidatePattern } from "../../lib/cache.js";

/**
 * Invalidate cache list yang terdampak ketika worker menyelesaikan signing.
 * Best-effort; kegagalan cache tidak menggagalkan outcome DB.
 */
export async function invalidateAffectedCaches({ userId, groupId = null, isPackage = false }) {
  if (!userId) return;
  try {
    await invalidatePattern(`docs:list:${userId}:*`);
    if (groupId) {
      // Dynamic import agar mock GroupCacheHelper di test tetap terbaca transparan.
      const { invalidateGroupDocumentMutationCache } = await import(
        "../../application/group-management/GroupCacheHelper.js"
      );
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
 * Helper bersama untuk membangun resultJson personal maupun group_finalize.
 * Pada path reuse (idempotent), hash/URL dan accessCode selalu mengikuti record DB
 * tersimpan, bukan attempt worker yang mungkin belum commit ke DB.
 */
export function buildSignedOutcomeResult({
  workerResult,
  payload,
  version,
  accessCodeOverride = null,
  extraFields = {},
}) {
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
    documentVersionId: payload.documentVersionId || null,
    versionId: version.id,
    reusedExistingVersion: reused,
    ...extraFields,
  };
}
