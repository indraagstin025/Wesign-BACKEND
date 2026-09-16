import crypto from "node:crypto";
import { invalidatePattern } from "../../lib/cache.js";

/**
 * [Redis P2-2] Cache key + TTL untuk paginated package list.
 *
 * Pattern: `pkgs:list:{userId}:p{page}:l{limit}:f{filterHash}`
 * - filterHash = MD5 8 char dari `JSON.stringify({ status, search })`
 * - TTL 60 detik. Mutation (create/update/delete/sign/restore) invalidate
 *   seluruh `pkgs:list:{userId}:*`.
 */
export const PKGS_LIST_CACHE_TTL_SECONDS = 60;

export const hashPkgFilters = (filters) =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify(filters))
    .digest("hex")
    .slice(0, 8);

export const pkgsListCacheKey = (userId, page, limit, filters) =>
  `pkgs:list:${userId}:p${page}:l${limit}:f${hashPkgFilters(filters)}`;

const pkgsListInvalidationPattern = (userId) => `pkgs:list:${userId}:*`;

/**
 * Invalidate seluruh paginated package list cache milik user.
 */
export async function invalidatePkgsListCache(userId) {
  if (!userId) return;
  await invalidatePattern(pkgsListInvalidationPattern(userId));
}

/**
 * Cross-invalidate docs:list saat package mutation affect
 * dokumen turunan (PackageItem). Pakai pattern langsung supaya tidak
 * tergantung circular import dari DocumentUseCases.
 */
export async function invalidateDocsListCacheForUser(userId) {
  if (!userId) return;
  await invalidatePattern(`docs:list:${userId}:*`);
}
