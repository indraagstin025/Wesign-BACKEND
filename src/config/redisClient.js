import { createClient } from 'redis';

/**
 * @file redisClient.js
 * @description Singleton Redis client untuk auth (refresh token store + revocation).
 *
 * Sebelumnya pakai `@upstash/redis` (REST) tapi:
 *   - Package tidak masuk dependencies → crash di production deploy.
 *   - Railway Redis pakai TCP, bukan Upstash REST.
 *   - Backend lain (`socket/socketHandler.js`, `lib/cache.js`) sudah pakai
 *     `redis` package (node-redis 5.x) dengan TCP. Konsisten satu library.
 *
 * Sekarang pakai `redis` package (sudah di dependencies). API node-redis 5.x
 * sudah camelCase native (`setEx`, `sAdd`, `sMembers`, dll), jadi tidak butuh
 * wrapper kompatibilitas.
 *
 * Connect non-blocking: client di-create dan `.connect()` dipanggil di
 * background. Sampai connection ready, `getRedisClient()` return null
 * sehingga caller fallback ke logic tanpa Redis (yang sudah diatur di
 * PrismaAuthRepository).
 */

const _state = { client: null, ready: false };

const REDIS_URL = process.env.REDIS_URL;

if (REDIS_URL) {
  console.log('🚀 Mendeteksi REDIS_URL, menghubungkan auth Redis client...');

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
    console.log('✅ [redisClient] ready');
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
