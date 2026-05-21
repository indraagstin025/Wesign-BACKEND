import { Redis } from '@upstash/redis';

const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;

/**
 * Internal state — mutable, diubah oleh ping check di startup.
 * Menggunakan object wrapper agar getter di bawah selalu membaca nilai terkini.
 */
const _state = { client: null, ready: false };

if (UPSTASH_URL && UPSTASH_TOKEN) {
    console.log('🚀 Mendeteksi Upstash credentials, menghubungkan...');

    const upstash = new Redis({
        url: UPSTASH_URL,
        token: UPSTASH_TOKEN,
    });

    /**
     * ✅ Wrapper: Menyeragamkan API Upstash agar kompatibel dengan
     * API standard `redis` package (camelCase) yang digunakan di seluruh service.
     */
    _state.client = {
        // ── String Operations ─────────────────────────────────────────────
        set: (key, value) => upstash.set(key, value),
        setEx: (key, ttl, value) => upstash.setex(key, ttl, value),
        get: async (key) => {
            const value = await upstash.get(key);
            if (value === null || value === undefined) return null;
            // ✅ Upstash auto-deserializes JSON → re-stringify untuk kompatibilitas
            return typeof value === 'string' ? value : JSON.stringify(value);
        },
        del: (...keys) => upstash.del(...keys),

        // ── Set Operations ────────────────────────────────────────────────
        sAdd: (key, ...members) => upstash.sadd(key, ...members),
        sMembers: (key) => upstash.smembers(key),
        sRem: (key, ...members) => upstash.srem(key, ...members),

        // ── Key Operations ────────────────────────────────────────────────
        expire: (key, seconds) => upstash.expire(key, seconds),
        keys: (pattern) => upstash.keys(pattern),

        // ── List Operations (untuk API log buffer) ────────────────────────
        lPush: (key, ...values) => upstash.lpush(key, ...values),
        // FIX: Duplikat lTrim dihapus — hanya satu definisi
        lTrim: (key, start, stop) => upstash.ltrim(key, start, stop),
        lLen: (key) => upstash.llen(key),
        rPop: async (key) => {
            const value = await upstash.rpop(key);
            if (value === null || value === undefined) return null;
            return typeof value === 'string' ? value : JSON.stringify(value);
        },
        rPopBatch: async (key, count) => {
            if (count <= 0) return [];
            const p = upstash.pipeline();
            for (let i = 0; i < count; i++) {
                p.rpop(key);
            }
            const results = await p.exec();
            return results
                .filter(val => val !== null && val !== undefined)
                .map(val => typeof val === 'string' ? val : JSON.stringify(val));
        },
        lRange: async (key, start, end) => {
            const values = await upstash.lrange(key, start, end);
            if (!values) return [];
            return values.map(val => typeof val === 'string' ? val : JSON.stringify(val));
        },

        // ── Utility ───────────────────────────────────────────────────────
        ping: () => upstash.ping(),
    };

    // FIX: Test koneksi saat startup — jika gagal, set _state.client = null
    // sehingga semua modul yang memanggil getRedisClient() akan dapat null yang benar.
    upstash.ping()
        .then((result) => {
            _state.ready = true;
            console.log('✅ Global Redis Client Connected (Upstash REST) — PONG:', result);
        })
        .catch((err) => {
            console.error('⚠️ Failed to connect Upstash Redis:', err.message);
            console.warn('⚠️ Redis akan dinonaktifkan. Fallback ke PostgreSQL langsung.');
            _state.client = null; // Aman: getter di bawah selalu baca _state.client
        });

} else {
    console.log('⚠️ UPSTASH credentials not set. Running without Redis caching.');
}

/**
 * ✅ FIX RACE CONDITION: Gunakan getter function daripada export langsung.
 * Dengan ini, semua pemanggil selalu mendapatkan nilai _state.client terkini,
 * bukan snapshot pada waktu module pertama kali di-import.
 *
 * @returns {object|null} Redis client wrapper, atau null jika tidak tersedia.
 */
export const getRedisClient = () => _state.client;

/**
 * @deprecated Gunakan getRedisClient() untuk menghindari race condition.
 * Export ini dipertahankan sementara untuk backward-compatibility.
 */
export default _state.client;
