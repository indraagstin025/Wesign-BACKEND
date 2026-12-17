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

const FLUSH_INTERVAL_MS = 1000; // flush tiap 1 detik
const MAX_BATCH_SIZE = 100;     // flush langsung kalau batch penuh

const buffer = [];
let flushTimer = null;

async function flushBuffer() {
    flushTimer = null;
    if (buffer.length === 0) return;

    // Splice supaya log baru yang masuk saat flush in-flight tidak ikut
    // di-flush ulang. Worst case: log baru akan ikut batch berikutnya.
    const batch = buffer.splice(0, buffer.length);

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
        console.error(`[TrafficLogger] Gagal flush batch: ${msg}`);
    }
}

function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(flushBuffer, FLUSH_INTERVAL_MS);
}

export const trafficLogger = (req, res, next) => {
    // Skip request ke file statis atau OPTIONS
    if (req.method === "OPTIONS" || req.url.includes("/public") || req.url.includes("favicon")) {
        return next();
    }

    const start = Date.now();

    // Hook ke event 'finish' response (saat response dikirim ke user)
    res.on("finish", () => {
        const duration = Date.now() - start;

        const logEntry = {
            method: req.method,
            endpoint: req.originalUrl || req.url,
            statusCode: res.statusCode,
            duration: duration,
            ipAddress: req.headers["x-forwarded-for"] || req.socket.remoteAddress || "0.0.0.0",
            userAgent: req.headers["user-agent"] || "Unknown",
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
 * [BE-14] Graceful shutdown — flush buffer sebelum process exit.
 * Panggil di app.js / server.js saat handle SIGTERM/SIGINT.
 */
export async function flushTrafficLoggerOnShutdown() {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    await flushBuffer();
}
