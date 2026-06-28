/**
 * @file redisClient.js
 * @description Singleton Redis client — now delegates to lib/cache.js to avoid
 * a second TCP connection. Previously created its own createClient() instance
 * duplicating the one in cache.js. Both read the same REDIS_URL, so sharing
 * one client cuts the Redis connection count in half.
 */

import { getClient } from "../lib/cache.js";

/**
 * @returns {import('redis').RedisClientType|null}
 */
export const getRedisClient = () => getClient();

/**
 * @deprecated Use getRedisClient() to avoid race condition.
 * Kept for backward-compatibility — always null at import time because
 * cache.js connects asynchronously. Migrate callers to getRedisClient().
 */
export default null;
