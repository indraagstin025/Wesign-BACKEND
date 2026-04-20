import { Redis } from '@upstash/redis';

const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;

let redisClient = null;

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
    redisClient = {
        // String Operations
        set: (key, value) => upstash.set(key, value),
        setEx: (key, ttl, value) => upstash.setex(key, ttl, value),
        get: async (key) => {
            const value = await upstash.get(key);
            if (value === null || value === undefined) return null;
            // ✅ Upstash auto-deserializes JSON → re-stringify untuk kompatibilitas
            // Standard `redis` package selalu return string, kode kita pakai JSON.parse()
            return typeof value === 'string' ? value : JSON.stringify(value);
        },
        del: (...keys) => upstash.del(...keys),

        // Set Operations (untuk tracking user tokens)
        sAdd: (key, ...members) => upstash.sadd(key, ...members),
        sMembers: (key) => upstash.smembers(key),
        sRem: (key, ...members) => upstash.srem(key, ...members),

        // Key Operations
        expire: (key, seconds) => upstash.expire(key, seconds),
        keys: (pattern) => upstash.keys(pattern),

        // List Operations (untuk API log buffer)
        lPush: (key, ...values) => upstash.lpush(key, ...values),
        lTrim: (key, start, stop) => upstash.ltrim(key, start, stop),
        lLen: (key) => upstash.llen(key),
        rPop: async (key) => {
            const value = await upstash.rpop(key);
            if (value === null || value === undefined) return null;
            // ✅ Upstash auto-deserializes → re-stringify untuk kompatibilitas JSON.parse()
            return typeof value === 'string' ? value : JSON.stringify(value);
        },

        // Utility
        ping: () => upstash.ping(),
    };

    // Test koneksi saat startup
    upstash.ping()
        .then((result) => {
            console.log('✅ Global Redis Client Connected (Upstash REST) — PONG:', result);
        })
        .catch((err) => {
            console.error('⚠️ Failed to connect Upstash Redis:', err.message);
            redisClient = null;
        });

} else {
    console.log('⚠️ UPSTASH credentials not set. Running without Redis caching.');
}

export default redisClient;
