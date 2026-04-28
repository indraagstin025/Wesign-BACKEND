/**
 * @file redisClient.js
 * @description Cache client (terpisah dari Pub/Sub adapter Socket.IO).
 *
 * Mengekspor singleton `redisClient` yang dipakai untuk caching data domain
 * (draft signature, group metadata, dll). Jika REDIS_URL tidak diset atau
 * koneksi gagal, modul ini mengembalikan stub no-op sehingga aplikasi tetap
 * dapat berjalan tanpa cache (gracefully degraded — tidak boleh menjatuhkan
 * proses Express).
 */

import { createClient } from "redis";

const REDIS_URL = process.env.REDIS_URL;

/**
 * Stub no-op yang aman dipakai sebagai fallback. Semua method async
 * mengembalikan nilai default yang konsisten dengan node-redis (string/null).
 */
const noopClient = {
    isReady: false,
    isFallback: true,
    async connect() { return undefined; },
    async get() { return null; },
    async set() { return null; },
    async setEx() { return null; },
    async del() { return 0; },
    async expire() { return 0; },
    async exists() { return 0; },
    on() { return this; },
};

let redisClient = noopClient;

if (REDIS_URL) {
    try {
        const client = createClient({
            url: REDIS_URL,
            socket: {
                tls: REDIS_URL.startsWith("rediss://"),
                rejectUnauthorized: false,
                reconnectStrategy: (retries) => Math.min(retries * 100, 3000),
            },
        });

        client.on("error", (err) => {
            // Jangan crash. Cache tidak wajib untuk fungsi bisnis.
            console.error("[redisClient] error:", err?.message || err);
        });

        client.on("ready", () => {
            console.log("[redisClient] connected & ready.");
        });

        // Non-blocking connect agar boot server tidak terhambat saat Redis lambat.
        client.connect().catch((err) => {
            console.error("[redisClient] initial connect failed:", err?.message || err);
        });

        redisClient = client;
    } catch (err) {
        console.error("[redisClient] init failed, falling back to no-op:", err?.message || err);
        redisClient = noopClient;
    }
} else {
    console.warn("[redisClient] REDIS_URL belum diset. Menggunakan fallback no-op (tanpa cache).");
}

/**
 * Helper aman untuk operasi cache. Membungkus pemanggilan agar error redis
 * tidak pernah merembet ke caller (fail-open: cache miss).
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {T} fallback
 * @returns {Promise<T>}
 */
export const safeCache = async (fn, fallback) => {
    try {
        return await fn();
    } catch (err) {
        console.error("[redisClient] cache op failed:", err?.message || err);
        return fallback;
    }
};

export default redisClient;
