/**
 * @file trafficLogger.js
 * @description Middleware untuk mencatat request API ke tabel `apiRequestLog`.
 *
 * [BE-14] Sebelumnya:
 *   1. Setiap request → 1 INSERT ke DB (`prisma.apiRequestLog.create`)
 *   2. Bikin instance Prisma sendiri (`new PrismaClient()`) — duplicate
 *      dengan `prismaClient.js` shared instance → connection pool double
 *
 * Untuk endpoint hot (mis. /dashboard, /auth/me), pattern ini bisa generate
 * ribuan INSERT per menit. Sekarang:
 *   1. Pakai shared Prisma instance dari `config/prismaClient.js`
 *   2. Buffer log di memory, flush ke DB tiap 1 detik atau saat batch >= 100
 *   3. `createMany` 1 round-trip untuk seluruh batch
 *
 * Result: -99% INSERT/menit di endpoint hot, -50% connection pool usage.
 *
 * Trade-off: kalau backend crash di window 1 detik, log batch yang belum
 * flush akan hilang. Acceptable karena traffic log adalah data analytics
 * (bukan critical audit log seperti `auditLog` yang tetap di-INSERT
 * langsung).
 */
import { getPrisma } from "../config/prismaClient.js";
import logger from "../utils/logger.js";

const FLUSH_INTERVAL_MS = 1000; // flush tiap 1 detik
const MAX_BATCH_SIZE = 100;     // flush langsung kalau batch penuh
const MAX_BUFFER_SIZE = 1000;   // batas maksimal buffer untuk cegah OOM saat DB lambat
const MAX_ENDPOINT_LEN = 500;
const MAX_USER_AGENT_LEN = 500;

const buffer = [];
let flushTimer = null;
let activeFlushPromise = null;
let lastDropWarnAt = 0;

/** Memangkas query string sensitif agar token/pencarian tidak masuk log analytics. */
function sanitizeEndpointPath(rawUrl) {
    return String(rawUrl || "").split("?")[0].slice(0, MAX_ENDPOINT_LEN) || "/";
}

async function runSingleFlush() {
    if (buffer.length === 0) return;

    // Splice maksimal MAX_BATCH_SIZE per flush agar bulk INSERT tetap ringan
    const batch = buffer.splice(0, MAX_BATCH_SIZE);

    try {
        // Validate userId — user mungkin sudah dihapus di window antara
        // request masuk ke buffer dan flush ke DB. Tanpa validasi, satu
        // user yang dihapus akan bikin seluruh batch gagal karena FK
        // constraint violation. Dengan combo onDelete: SetNull di schema +
        // pre-flush check, log tetap masuk dengan userId=null untuk row
        // yang user-nya sudah hilang.
        const userIds = [...new Set(batch.map(l => l.userId).filter(Boolean))];
        let validIds = new Set();
        if (userIds.length > 0) {
            const existing = await getPrisma().user.findMany({
                where: { id: { in: userIds } },
                select: { id: true },
            });
            validIds = new Set(existing.map(u => u.id));
        }

        await getPrisma().apiRequestLog.createMany({
            data: batch.map(log => ({
                ...log,
                userId: log.userId && validIds.has(log.userId) ? log.userId : null,
            })),
            skipDuplicates: true,
        });
    } catch (error) {
        // Error logging jangan sampai bikin aplikasi crash. Log saja.
        // Sanitize multi-line Prisma error agar log tetap satu baris dan
        // informatif (max 300 chars supaya tidak banjirin log aggregator).
        const msg = (error?.message || String(error)).replace(/\s+/g, " ").slice(0, 300);
        logger.error(`[TrafficLogger] Gagal flush batch: ${msg}`);
    }
}

function flushBuffer() {
    flushTimer = null;
    if (activeFlushPromise) return activeFlushPromise;
    if (buffer.length === 0) return Promise.resolve();

    activeFlushPromise = (async () => {
        try {
            await runSingleFlush();
        } finally {
            activeFlushPromise = null;
            if (buffer.length >= MAX_BATCH_SIZE) {
                flushBuffer();
            } else if (buffer.length > 0) {
                scheduleFlush();
            }
        }
    })();

    return activeFlushPromise;
}

function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(flushBuffer, FLUSH_INTERVAL_MS);
    flushTimer.unref?.();
}

export const trafficLogger = (req, res, next) => {
    // Skip request ke file statis atau OPTIONS
    const rawPath = req.url || "";
    if (req.method === "OPTIONS" || rawPath.includes("/public") || rawPath.includes("favicon")) {
        return next();
    }

    const start = Date.now();

    // Hook ke event 'finish' response (saat response dikirim ke user)
    res.on("finish", () => {
        if (buffer.length >= MAX_BUFFER_SIZE) {
            const now = Date.now();
            if (now - lastDropWarnAt >= 10_000) {
                lastDropWarnAt = now;
                logger.warn(`[TrafficLogger] Buffer penuh (${MAX_BUFFER_SIZE}), entri traffic baru di-drop.`);
            }
            return;
        }

        const duration = Date.now() - start;

        const logEntry = {
            method: req.method,
            endpoint: sanitizeEndpointPath(req.originalUrl || req.url),
            statusCode: res.statusCode,
            duration: duration,
            ipAddress: req.ip || req.socket?.remoteAddress || "0.0.0.0",
            userAgent: String(req.headers["user-agent"] || "Unknown").slice(0, MAX_USER_AGENT_LEN),
            userId: req.user ? req.user.id : null,
        };

        buffer.push(logEntry);

        // Force flush kalau batch sudah penuh
        if (buffer.length >= MAX_BATCH_SIZE) {
            // Cancel scheduled timer dan flush sekarang
            if (flushTimer) {
                clearTimeout(flushTimer);
                flushTimer = null;
            }
            // Fire-and-forget — tidak blocking response
            flushBuffer();
        } else {
            scheduleFlush();
        }
    });

    next();
};

/**
 * [BE-14] Graceful shutdown — flush seluruh buffer sebelum process exit.
 * Panggil di app.js / server.js saat handle SIGTERM/SIGINT.
 */
export async function flushTrafficLoggerOnShutdown() {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    if (activeFlushPromise) {
        await activeFlushPromise;
    }
    while (buffer.length > 0) {
        if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }
        const before = buffer.length;
        await flushBuffer();
        if (buffer.length >= before) break;
    }
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
}
