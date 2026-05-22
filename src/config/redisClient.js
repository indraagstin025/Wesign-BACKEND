import { createClient } from 'redis';

/**
 * @file redisClient.js
 * @description Singleton Redis client untuk auth (refresh token store + revocation).
 *
 * Pakai `redis` package (node-redis 5.x) dengan TCP connection via REDIS_URL.
 * Konsisten dengan `lib/cache.js` dan `socket/socketHandler.js` yang sudah
 * pakai library yang sama — satu Redis instance untuk semua kebutuhan
 * (auth, CSRF cache, query cache, Socket.IO adapter pub/sub).
 *
 * Sebelumnya: pakai Upstash REST API via `@upstash/redis` package. Ganti
 * ke TCP karena:
 *   - Latency lebih rendah saat Redis di region yang sama dengan backend
 *     (Railway Redis SG <5ms vs Upstash US ~250ms).
 *   - Konsisten library dengan komponen Redis lain (1 connection pool).
 *   - Socket.IO adapter wajib TCP (REST tidak support pub/sub) — pakai TCP
 *     juga untuk auth supaya tidak punya 2 koneksi Redis berbeda.
 *
 * Connect non-blocking: client di-create dan `.connect()` dipanggil di
 * background. Sampai connection ready, `getRedisClient()` return null
 * sehingga caller fallback ke logic tanpa Redis (yang sudah diatur di
 * PrismaAuthRepository).
 */

const _state = { client: null, ready: false };

const REDIS_URL = process.env.REDIS_URL_UPSTASH || process.env.REDIS_URL;
const REDIS_SOURCE = process.env.REDIS_URL_UPSTASH ? 'REDIS_URL_UPSTASH' : 'REDIS_URL';

if (REDIS_URL) {
  console.log(`🚀 Mendeteksi ${REDIS_SOURCE}, menghubungkan auth Redis client...`);

  const client = createClient({
    url: REDIS_URL,
    socket: {
      tls: REDIS_URL.startsWith('rediss://'),
      rejectUnauthorized: false, // Railway pakai self-signed cert
      // Linear backoff sampai 5 detik max — sama dengan lib/cache.js
      reconnectStrategy: (retries) => Math.min(retries * 200, 5000),
    },
  });

  client.on('error', (err) => {
    // Tidak throw — biarkan reconnectStrategy handle
    console.warn('[redisClient] error:', err.message);
  });

  client.on('connect', () => {
    console.log('[redisClient] connecting...');
  });

  client.on('ready', () => {
    _state.client = client;
    _state.ready = true;
    console.log('✅ [redisClient] ready (auth Redis connected)');
  });

  client.on('end', () => {
    _state.ready = false;
    console.warn('[redisClient] connection ended');
  });

  // Fire-and-forget connect — kalau gagal log saja, jangan crash app.
  // Caller (PrismaAuthRepository) sudah handle null dengan fallback.
  client.connect().catch((err) => {
    console.error('[redisClient] failed to connect:', err.message);
    console.warn('[redisClient] auth Redis disabled, fallback ke flow tanpa Redis.');
    _state.client = null;
  });
} else {
  console.log('⚠️ REDIS_URL not set. Auth Redis client disabled.');
}

/**
 * Getter — return current client atau null bila belum ready / gagal connect.
 *
 * Pakai getter (bukan export langsung) supaya semua caller selalu baca state
 * terkini, bukan snapshot saat module pertama di-import (race condition fix).
 *
 * @returns {import('redis').RedisClientType|null}
 */
export const getRedisClient = () => _state.client;

/**
 * @deprecated Gunakan getRedisClient() untuk menghindari race condition.
 * Pertahankan untuk backward-compatibility — saat module pertama di-import,
 * client masih null karena connect async. Caller yang import default akan
 * dapat null forever. Migrate ke getRedisClient().
 */
export default _state.client;
