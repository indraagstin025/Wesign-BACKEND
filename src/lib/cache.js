/**
 * @file cache.js
 * @description Cache helper terpusat dengan Redis backend + fallback in-memory.
 *
 * ## Tujuan
 *
 * Memberikan abstraksi cache yang konsisten untuk seluruh codebase:
 * - Cache hit ratio tinggi untuk data read-heavy
 * - Multi-instance support via Redis (CSRF, signed URL, dll yang
 *   sebelumnya pakai in-memory Map)
 * - Graceful fallback kalau Redis tidak tersedia (dev mode, atau Redis down)
 *
 * ## Pattern Utama
 *
 * 1. **Cache-Aside (Lazy Load)** — Default pattern:
 *    ```js
 *    const data = await cacheAside('user:123:profile', () => fetchFromDb(), 300);
 *    ```
 *
 * 2. **Write-Through Invalidation** — Saat write/update:
 *    ```js
 *    await prisma.user.update(...);
 *    await invalidate(`user:${userId}:profile`);
 *    ```
 *
 * 3. **Pattern Invalidation** — Saat affect banyak key:
 *    ```js
 *    await invalidatePattern('docs:user:abc:*'); // Clear semua paginated cache
 *    ```
 *
 * ## Fallback Behavior
 *
 * Bila `REDIS_URL` env variable tidak set atau Redis disconnect:
 * - `cacheAside` → fallback execute fn() langsung tanpa cache
 * - `invalidate` / `invalidatePattern` → no-op (silent)
 * - Aplikasi tetap berjalan normal, tidak crash
 *
 * Ini memastikan dev experience tetap mulus tanpa Redis dan production
 * bisa survive Redis downtime singkat.
 *
 * ## Connection Lifecycle
 *
 * - `initCache()` di-call di app.js saat startup. Idempotent — call kedua
 *   return existing client.
 * - Connection di-share dengan Socket.IO Redis Adapter via `getSocketAdapterClients()`
 *   bila perlu (TODO: pertimbangkan refactor agar single instance).
 * - `closeCache()` di-call saat graceful shutdown (SIGTERM/SIGINT).
 *
 * ## Logging
 *
 * Semua error operasi cache di-log via `console.warn` (non-fatal). Cache
 * miss bukan error, jadi tidak log. Cache hit ratio bisa di-track di
 * observability layer (Datadog, Prometheus, dll) — TODO future.
 */

import { createClient } from "redis";
import logger from "../utils/logger.js";

let client = null;
let initPromise = null;

/**
 * Inisialisasi Redis client. Idempotent.
 *
 * @returns {Promise<import("redis").RedisClientType|null>} Client atau null
 *   bila REDIS_URL tidak set / connection gagal.
 */
export async function initCache() {
  if (client) return client;
  if (initPromise) return initPromise;

  const url = process.env.REDIS_URL_UPSTASH || process.env.REDIS_URL;
  const source = process.env.REDIS_URL_UPSTASH ? "REDIS_URL_UPSTASH" : "REDIS_URL";

  if (!url) {
    logger.warn("[cache] REDIS_URL_UPSTASH/REDIS_URL not set, cache disabled (fallback in-memory mode)");
    return null;
  }

  const connectTimeoutMs = Math.max(1000, Number(process.env.REDIS_CONNECT_TIMEOUT_MS) || 5000);

  initPromise = (async () => {
    let newClient = null;
    try {
      newClient = createClient({
        url,
        socket: {
          tls: url.startsWith("rediss://"),
          rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED === "true",
          connectTimeout: connectTimeoutMs,
          // Reconnect strategy: linear backoff sampai 5 detik max
          reconnectStrategy: (retries) => Math.min(retries * 200, 5000),
        },
      });

      newClient.on("error", (err) => {
        // Tidak throw — biarkan reconnect strategy handle
        logger.warn(`[cache] Redis client error: ${err.message}`);
      });

      newClient.on("connect", () => {
        logger.info(`[cache] Redis connecting via ${source}...`);
      });

      newClient.on("ready", () => {
        logger.info("[cache] Redis ready");
      });

      newClient.on("end", () => {
        logger.warn("[cache] Redis connection ended");
      });

      await newClient.connect();
      client = newClient;
      return client;
    } catch (err) {
      logger.error(`[cache] Failed to connect Redis: ${err.message}`);
      logger.warn("[cache] Falling back to no-cache mode");
      try {
        await newClient?.destroy?.();
      } catch {
        // ignore cleanup error
      }
      client = null;
      return null;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

/**
 * Get current Redis client. Untuk operasi advanced yang tidak ter-cover
 * helper di file ini (mis. raw INCR, EXPIRE, dll).
 *
 * @returns {import("redis").RedisClientType|null}
 */
export function getClient() {
  return client;
}

/**
 * Close Redis connection. Panggil saat graceful shutdown.
 */
export async function closeCache() {
  if (!client) return;
  try {
    await client.quit();
  } catch (err) {
    logger.warn(`[cache] Error closing Redis: ${err.message}`);
  } finally {
    client = null;
  }
}

/**
 * Cache-aside helper. Pattern utama untuk most read-heavy resources.
 *
 * Bila Redis tidak tersedia (null client) atau error saat read/write,
 * fallback langsung ke `fn()` tanpa cache. App tetap functional.
 *
 * @template T
 * @param {string} key - Cache key (pakai colon-separated namespace, mis. `user:${id}:profile`)
 * @param {() => Promise<T>} fn - Function yang fetch data dari source (DB)
 * @param {number} [ttlSeconds=300] - TTL cache. Default 5 menit.
 * @returns {Promise<T>}
 */
let _fallbackWarned = false;

export async function cacheAside(key, fn, ttlSeconds = 300) {
  if (!client) {
    if (!_fallbackWarned) {
      logger.warn("[cache] Redis not available — cacheAside falling back to direct DB for all keys. Set REDIS_URL_UPSTASH/REDIS_URL to enable caching.");
      _fallbackWarned = true;
    }
    return fn();
  }

  try {
    const cached = await client.get(key);
    if (cached !== null) {
      return JSON.parse(cached);
    }
  } catch (err) {
    logger.warn(`[cache] read fail for ${key}: ${err.message}`);
    // Fall through ke fn() di bawah
  }

  const value = await fn();

  // Skip cache kalau result null/undefined (tidak useful di-cache)
  if (value === null || value === undefined) {
    return value;
  }

  try {
    await client.setEx(key, ttlSeconds, JSON.stringify(value));
  } catch (err) {
    logger.warn(`[cache] write fail for ${key}: ${err.message}`);
  }

  return value;
}

/**
 * Invalidate single cache key.
 *
 * @param {string} key
 * @returns {Promise<void>}
 */
export async function invalidate(key) {
  if (!client) return;
  try {
    await client.del(key);
  } catch (err) {
    logger.warn(`[cache] invalidate fail for ${key}: ${err.message}`);
  }
}

/**
 * Invalidate semua key yang match pattern.
 *
 * Pakai SCAN (bukan KEYS) untuk non-blocking di production besar.
 * Cocok untuk pattern relasi mis. `docs:user:${userId}:*`.
 *
 * @param {string} pattern - Redis glob pattern (mis. `user:*:quota`)
 * @returns {Promise<number>} Jumlah key yang di-delete
 */
export async function invalidatePattern(pattern) {
  if (!client) return 0;
  let deleted = 0;
  try {
    // SCAN iterator — non-blocking, batch 100
    for await (const key of client.scanIterator({ MATCH: pattern, COUNT: 100 })) {
      // node-redis v5 returns array per iteration; v4 returns string per iteration
      const keys = Array.isArray(key) ? key : [key];
      if (keys.length > 0) {
        const count = await client.del(keys);
        deleted += typeof count === "number" ? count : 0;
      }
    }
  } catch (err) {
    logger.warn(`[cache] invalidatePattern fail for ${pattern}: ${err.message}`);
  }
  return deleted;
}

/**
 * Set value langsung tanpa cache-aside pattern. Berguna untuk:
 * - Lock keys (NX option)
 * - Counter (incr)
 * - Token storage (CSRF, refresh blacklist)
 *
 * @param {string} key
 * @param {string|object} value - String atau object (akan di-JSON.stringify)
 * @param {number} [ttlSeconds] - Optional TTL
 * @returns {Promise<boolean>} true bila berhasil, false bila Redis tidak tersedia/gagal
 */
export async function set(key, value, ttlSeconds) {
  if (!client) return false;
  try {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    if (ttlSeconds) {
      await client.setEx(key, ttlSeconds, serialized);
    } else {
      await client.set(key, serialized);
    }
    return true;
  } catch (err) {
    logger.warn(`[cache] set fail for ${key}: ${err.message}`);
    return false;
  }
}

/**
 * Get value mentah (string). Tidak parse JSON.
 *
 * @param {string} key
 * @returns {Promise<string|null>}
 */
export async function get(key) {
  if (!client) return null;
  try {
    return await client.get(key);
  } catch (err) {
    logger.warn(`[cache] get fail for ${key}: ${err.message}`);
    return null;
  }
}

/**
 * Get + parse JSON value.
 *
 * @template T
 * @param {string} key
 * @returns {Promise<T|null>}
 */
export async function getJSON(key) {
  const raw = await get(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
    logger.warn(`[cache] JSON parse fail for ${key}: ${err.message}`);
    return null;
  }
}

/**
 * Cek apakah cache ready (client connected dan operational).
 * Berguna untuk skip cache write di middleware kalau Redis sedang issue.
 *
 * @returns {boolean}
 */
export function isReady() {
  return client !== null && client.isReady === true;
}
