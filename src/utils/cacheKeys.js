/**
 * @file cacheKeys.js
 * @description Helper terpusat untuk standarisasi pembuatan cache key dan invalidation pattern.
 */
import crypto from "node:crypto";

export const hashFilters = (filters = {}) =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify(filters || {}))
    .digest("hex")
    .slice(0, 8);

export const docsListCacheKey = (userId, page, limit, filters = {}) =>
  `docs:list:${userId}:p${page}:l${limit}:f${hashFilters(filters)}`;

export const docsListInvalidationPattern = (userId) =>
  `docs:list:${userId}:*`;

export default {
  hashFilters,
  docsListCacheKey,
  docsListInvalidationPattern,
};
