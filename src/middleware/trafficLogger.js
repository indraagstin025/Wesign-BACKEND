import { getRedisClient } from "../config/redisClient.js";
import prisma from "../config/prismaClient.js";

// FIX: Tidak lagi membuat new PrismaClient() di sini.
// Menggunakan instance global dari prismaClient.js agar tidak terjadi
// "Too many connections" akibat banyak instance pool yang terbuka.

// ✅ Redis List Key untuk buffering log
const REDIS_LOG_BUFFER = "api_logs_buffer";
const MAX_BUFFER_SIZE = 500; // Maksimum log di Redis sebelum auto-trim

export const trafficLogger = (req, res, next) => {
    // Jangan catat request ke file statis atau OPTIONS
    if (req.method === "OPTIONS" || req.url.includes("/public") || req.url.includes("favicon")) {
        return next();
    }

    const start = Date.now();

    // Hook ke event 'finish' response (saat response dikirim ke user)
    res.on("finish", () => {
        // FIX: Jangan jadikan callback ini async langsung.
        // Bungkus logika async ke dalam IIFE ber-try/catch agar
        // unhandled promise rejection tidak bisa crash server.
        (async () => {
            const duration = Date.now() - start;

            try {
                const userId = req.user ? req.user.id : null;

                const logEntry = {
                    method: req.method,
                    endpoint: req.originalUrl || req.url,
                    statusCode: res.statusCode,
                    duration: duration,
                    ipAddress: req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "0.0.0.0",
                    userAgent: req.headers["user-agent"] || "Unknown",
                    userId: userId,
                    createdAt: new Date().toISOString(),
                };

                // FIX: Panggil getRedisClient() di sini (bukan saat import)
                // sehingga jika ping gagal dan client menjadi null, kita
                // selalu mendapatkan nilai terkini, bukan snapshot lama.
                const redis = getRedisClient();

                if (redis) {
                    // ✅ [REDIS] Simpan log ke Redis List (buffer sementara)
                    await redis.lPush(REDIS_LOG_BUFFER, JSON.stringify(logEntry));

                    // Auto-trim agar Redis tidak kepenuhan (simpan hanya 500 log terbaru)
                    await redis.lTrim(REDIS_LOG_BUFFER, 0, MAX_BUFFER_SIZE - 1);
                } else {
                    // Fallback: Jika Redis tidak tersedia, langsung simpan ke PostgreSQL
                    await prisma.apiRequestLog.create({
                        data: {
                            method: logEntry.method,
                            endpoint: logEntry.endpoint,
                            statusCode: logEntry.statusCode,
                            duration: logEntry.duration,
                            ipAddress: logEntry.ipAddress,
                            userAgent: simplifyUserAgent(logEntry.userAgent),
                            userId: logEntry.userId,
                        },
                    });
                }
            } catch (error) {
                // Error logging jangan sampai bikin aplikasi crash
                console.error("[TrafficLogger] Gagal mencatat log:", error.message);
            }
        })();
    });

    next();
};

/**
 * ✅ Fungsi Pembantu: Meringkas UserAgent agar tidak membebani database
 */
const simplifyUserAgent = (ua) => {
    if (!ua || ua === "Unknown") return "Unknown";
    const browsers = ["Chrome", "Firefox", "Safari", "Edge", "PostmanRuntime"];
    const os = ["Windows", "Macintosh", "Android", "iPhone", "Linux"];

    const foundBrowser = browsers.find(b => ua.includes(b)) || "Other";
    const foundOS = os.find(o => ua.includes(o)) || "Unknown OS";

    return `${foundBrowser.replace("PostmanRuntime", "Postman")} / ${foundOS}`;
};

/**
 * ✅ Fungsi Batch Flush: Memindahkan log dari Redis Buffer ke PostgreSQL secara massal.
 * Menggunakan metode "Peek-Insert-Trim" agar data tidak hilang jika DB down.
 */
export const flushLogsToDatabase = async () => {
    // FIX: Selalu panggil getRedisClient() saat runtime, bukan cached value dari import
    const redis = getRedisClient();
    if (!redis) return;

    try {
        const bufferLength = await redis.lLen(REDIS_LOG_BUFFER);
        if (bufferLength === 0) return;

        const batchSize = Math.min(bufferLength, MAX_BUFFER_SIZE);

        // 1. Peek: Ambil data dari ekor (log terlama) tanpa menghapusnya dulu
        const rawLogs = await redis.lRange(REDIS_LOG_BUFFER, -batchSize, -1);

        // FIX: Guard parsing — jika satu entry corrupt, jangan crash seluruh batch
        const logs = rawLogs.reduce((acc, raw) => {
            try {
                acc.push(JSON.parse(raw));
            } catch {
                console.warn("[TrafficLogger] Skipping malformed log entry:", raw?.slice?.(0, 80));
            }
            return acc;
        }, []);

        if (logs.length === 0) return;

        // FIX: Validasi userId — user mungkin sudah dihapus saat log masih di Redis buffer.
        // Tanpa validasi ini, satu user yang dihapus akan membuat seluruh batch createMany
        // gagal karena FK constraint violation.
        const userIds = [...new Set(logs.map(l => l.userId).filter(Boolean))];
        let validIds = new Set();
        if (userIds.length > 0) {
            const existing = await prisma.user.findMany({
                where: { id: { in: userIds } },
                select: { id: true },
            });
            validIds = new Set(existing.map(u => u.id));
        }

        // 2. Insert: Simpan ke PostgreSQL
        await prisma.apiRequestLog.createMany({
            data: logs.map(log => ({
                method: log.method,
                endpoint: log.endpoint,
                statusCode: log.statusCode,
                duration: log.duration,
                ipAddress: log.ipAddress,
                userAgent: simplifyUserAgent(log.userAgent),
                userId: log.userId && validIds.has(log.userId) ? log.userId : null,
                createdAt: new Date(log.createdAt), // ✅ Gunakan waktu asli saat request terjadi
            })),
            skipDuplicates: true,
        });

        // 3. Trim: Jika insert berhasil, baru potong/hapus dari Redis
        await redis.lTrim(REDIS_LOG_BUFFER, 0, -(batchSize + 1));

        console.log(`[TrafficLogger] ✅ ${logs.length} log berhasil dipindahkan ke PostgreSQL.`);
    } catch (error) {
        // FIX: Sanitize multi-line Prisma error agar log tetap satu baris dan informatif.
        const msg = (error?.message || String(error)).replace(/\s+/g, " ").slice(0, 300);
        console.error(`[TrafficLogger] ❌ Gagal flush log ke database: ${msg}`);
        // Data tetap ada di Redis karena lTrim tidak terpanggil, akan dicoba lagi di cron berikutnya.
    }
};