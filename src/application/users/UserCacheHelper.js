import { invalidate } from "../../lib/cache.js";

export const PROFILE_CACHE_TTL_SECONDS = 60;
export const QUOTA_CACHE_TTL_SECONDS = 60;

export const profileCacheKey = (userId) => `user:profile:${userId}`;
export const quotaCacheKey = (userId) => `user:quota:${userId}`;
export const userPicturesCacheKey = (userId, page = 1, limit = 20) =>
  `user:pictures:${userId}:${page}:${limit}`;

export const userPicturesCachePattern = (userId) => `user:pictures:${userId}:*`;

/**
 * Helper public — invalidate cache profile + quota sekaligus.
 * Berguna untuk caller external (mis. adminService, documentService).
 *
 * @param {string} userId
 */
export const invalidateUserCache = async (userId) => {
  if (!userId) return;
  await Promise.all([
    invalidate(profileCacheKey(userId)),
    invalidate(quotaCacheKey(userId)),
  ]);
};

/**
 * Helper public — invalidate quota cache saja (untuk mutation yang
 * affect counters tapi tidak profile).
 *
 * @param {string} userId
 */
export const invalidateUserQuotaCache = async (userId) => {
  if (!userId) return;
  await invalidate(quotaCacheKey(userId));
};
