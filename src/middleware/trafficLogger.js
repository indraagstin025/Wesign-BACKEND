import redisClient from "../config/redisClient.js";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// ✅ Redis List Key untuk buffering log
const REDIS_LOG_BUFFER = "api_logs_buffer";
const MAX_BUFFER_SIZE = 500; // Maksimum log di Redis sebelum auto-trim

export const trafficLogger = async (req, res, next) => {
    // Jangan catat request ke file statis atau OPTIONS
    if (req.method === "OPTIONS" || req.url.includes("/public") || req.url.includes("favicon")) {
        return next();
    }

    const start = Date.now();

    // Hook ke event 'finish' response (saat response dikirim ke user)
    res.on("finish", async () => {
        const duration = Date.now() - start;

        try {
            const userId = req.user ? req.user.id : null;

            const logEntry = {
                method: req.method,
                endpoint: req.originalUrl || req.url,
                statusCode: res.statusCode,
                duration: duration,
                ipAddress: req.headers["x-forwarded-for"] || req.socket.remoteAddress || "0.0.0.0",
                userAgent: req.headers["user-agent"] || "Unknown",
                userId: userId,
                createdAt: new Date().toISOString(),
            };

            if (redisClient) {
                // ✅ [REDIS] Simpan log ke Redis List (buffer sementara)
                // Ini 100x lebih cepat daripada INSERT ke PostgreSQL setiap request
                await redisClient.lPush(REDIS_LOG_BUFFER, JSON.stringify(logEntry));

                // Auto-trim agar Redis tidak kepenuhan (simpan hanya 500 log terbaru)
                await redisClient.lTrim(REDIS_LOG_BUFFER, 0, MAX_BUFFER_SIZE - 1);
            } else {
                // Fallback: Jika Redis tidak tersedia, langsung simpan ke PostgreSQL
                await prisma.apiRequestLog.create({
                    data: {
                        method: logEntry.method,
                        endpoint: logEntry.endpoint,
                        statusCode: logEntry.statusCode,
                        duration: logEntry.duration,
                        ipAddress: logEntry.ipAddress,
                        userAgent: logEntry.userAgent,
                        userId: logEntry.userId,
                    },
                });
            }
        } catch (error) {
            // Error logging jangan sampai bikin aplikasi crash
            console.error("[TrafficLogger] Gagal mencatat log:", error.message);
        }
    });

    next();
};

/**
 * ✅ Fungsi Batch Flush: Memindahkan log dari Redis Buffer ke PostgreSQL secara massal.
 * Dipanggil oleh Cron Job setiap 5 menit atau sesuai kebutuhan.
 */
export const flushLogsToDatabase = async () => {
    if (!redisClient) return;

    try {
        const bufferLength = await redisClient.lLen(REDIS_LOG_BUFFER);
        if (bufferLength === 0) return;

        // Ambil semua log dari buffer
        const batchSize = Math.min(bufferLength, MAX_BUFFER_SIZE);
        const logs = [];

        for (let i = 0; i < batchSize; i++) {
            const raw = await redisClient.rPop(REDIS_LOG_BUFFER);
            if (raw) {
                logs.push(JSON.parse(raw));
            }
        }

        if (logs.length === 0) return;

        // Batch INSERT ke PostgreSQL menggunakan createMany
        await prisma.apiRequestLog.createMany({
            data: logs.map(log => ({
                method: log.method,
                endpoint: log.endpoint,
                statusCode: log.statusCode,
                duration: log.duration,
                ipAddress: log.ipAddress,
                userAgent: log.userAgent,
                userId: log.userId,
            })),
            skipDuplicates: true,
        });

        console.log(`[TrafficLogger] ✅ ${logs.length} log berhasil dipindahkan dari Redis ke PostgreSQL.`);
    } catch (error) {
        console.error("[TrafficLogger] ❌ Gagal flush log ke database:", error.message);
    }
};