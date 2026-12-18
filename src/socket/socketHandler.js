import { getPrisma } from '../config/prismaClient.js';
import jwt from 'jsonwebtoken';
import { createClient } from 'redis';
import { createAdapter } from '@socket.io/redis-adapter';
import { get, set } from '../lib/cache.js';
import { parse as parseCookies } from 'cookie';
import { ACCESS_COOKIE_NAME, SESSION_ABSOLUTE_TTL_SECONDS } from '../utils/authCookieHelper.js';
import { jwtVerifyOptions } from '../config/authJwt.js';
import { registerSocketServer } from './socketRegistry.js';
import logger from '../utils/logger.js';

// ✅ Import Bucket Name dari config terpusat
import { supabaseBucket } from '../config/supabaseAdmin.js';

// Ambil URL Redis (selaras dengan cache.js: prioritaskan REDIS_URL standar lalu fallback REDIS_URL_UPSTASH)
const REDIS_URL = process.env.REDIS_URL || process.env.REDIS_URL_UPSTASH;
const SOCKET_REDIS_ENABLED = process.env.SOCKET_REDIS_ENABLED === 'true';
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_BUCKET = supabaseBucket || process.env.SUPABASE_BUCKET || process.env.SUPABASE_BUCKET_NAME;

let activePubClient = null;
let activeSubClient = null;

/**
 * Menutup koneksi Redis Pub/Sub milik Socket.IO Adapter saat graceful shutdown.
 */
export const closeSocketAdapter = async () => {
    const clients = [activePubClient, activeSubClient].filter(Boolean);
    activePubClient = null;
    activeSubClient = null;
    await Promise.all(
        clients.map(async (c) => {
            try {
                if (typeof c.quit === 'function') {
                    await c.quit();
                } else {
                    await c.destroy?.();
                }
            } catch (err) {
                logger.warn(`[Socket] Error closing Redis adapter client: ${err.message}`);
            }
        }),
    );
};

// [CR-3] Fail-fast: ACCESS_TOKEN_SECRET wajib diset.
// Sebelumnya pakai fallback string literal "super-secret-key-123" yang sudah
// bocor di repo — bila env miss-config, attacker bisa menandatangani JWT
// sembarangan dengan secret default dan bypass autentikasi WebSocket.
// Pola sama dengan PrismaAuthRepository yang juga throw saat env hilang.
const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;
if (!ACCESS_TOKEN_SECRET) {
    throw new Error("ACCESS_TOKEN_SECRET harus didefinisikan di environment variables (Socket auth).");
}

/**
 * Helper: Mengubah path relatif menjadi Full URL Public Supabase.
 * Menggunakan 'supabaseBucket' yang diimport dari config/supabaseAdmin.js
 */
const formatAvatarUrl = (path) => {
    // 1. Jika path kosong/null, return null
    if (!path) return null;

    // 2. Jika path sudah berupa URL lengkap (misal login via Google), kembalikan langsung
    if (path.startsWith("http")) return path;

    // 3. Validasi Env & Config
    if (!SUPABASE_URL || !SUPABASE_BUCKET) {
        logger.warn("SUPABASE_URL atau supabaseBucket belum terkonfigurasi dengan benar.");
        // Fallback: kembalikan path aslinya daripada error
        return path;
    }

    // 4. Rakit URL
    // Format: [PROJECT_URL]/storage/v1/object/public/[NAMA_BUCKET]/[PATH_FILE]
    return `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${path}`;
};

export const initSocket = (io) => {
    registerSocketServer(io);

    // --- 1. SETUP REDIS ADAPTER ---
    if (SOCKET_REDIS_ENABLED && REDIS_URL) {
        const connectTimeoutMs = Math.max(1000, Number(process.env.REDIS_CONNECT_TIMEOUT_MS) || 5000);
        const pubClient = createClient({
            url: REDIS_URL,
            socket: {
                tls: REDIS_URL.startsWith('rediss://'),
                rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED === 'true',
                connectTimeout: connectTimeoutMs,
            },
        });
        const subClient = pubClient.duplicate();
        activePubClient = pubClient;
        activeSubClient = subClient;

        pubClient.on('error', (err) => logger.warn(`[Socket Redis Pub] Error: ${err.message}`));
        subClient.on('error', (err) => logger.warn(`[Socket Redis Sub] Error: ${err.message}`));

        // Non-blocking connection to allow server to start immediately
        Promise.all([pubClient.connect(), subClient.connect()])
            .then(() => {
                io.adapter(createAdapter(pubClient, subClient));
                logger.info('[Socket] Redis Adapter terhubung (Cluster Mode Ready)');
            })
            .catch(async (error) => {
                logger.warn(`[Socket] Gagal connect Redis Adapter, fallback ke Memory Adapter: ${error.message}`);
                await closeSocketAdapter();
            });
    } else {
        logger.info('[Socket] Redis Adapter disabled: menggunakan memory adapter lokal');
    }

    // --- 2. MIDDLEWARE AUTH (Cookie / Handshake Auth Token) ---
    io.use(async (socket, next) => {
        try {
            let accessToken = null;

            // 1. PRIMARY: Baca cookie wesign_access dari handshake header cookie (Pola HttpOnly Cookie)
            const rawCookies = socket.handshake.headers?.cookie;
            if (rawCookies) {
                try {
                    const parsed = parseCookies(rawCookies);
                    accessToken = parsed[ACCESS_COOKIE_NAME];
                } catch {
                    // Abaikan kesalahan parsing cookie
                }
            }

            // 2. FALLBACK: Token dari handshake auth (masa kompatibilitas frontend)
            if (!accessToken && socket.handshake.auth?.token) {
                accessToken = socket.handshake.auth.token;
            }

            if (!accessToken) {
                return next(new Error("Authentication error: Access token missing."));
            }

            // Validasi JWT Token
            let user = null;
            let sessionStartedAt = null;

            try {
                // [CR-3] Pakai ACCESS_TOKEN_SECRET dari module-level constant
                // (sudah divalidasi non-null saat module load).
                const decoded = jwt.verify(accessToken, ACCESS_TOKEN_SECRET, jwtVerifyOptions);
                if (decoded?.userId) {
                    user = { id: decoded.userId };
                    sessionStartedAt =
                        Number(decoded.session_started_at) || Number(decoded.iat) || null;
                }
            } catch (err) {
                logger.error(`[Socket Auth] JWT Verification failed: ${err.message}`);
                socket.emit("session_expired", {
                    message: "Sesi Anda telah berakhir. Silakan login kembali.",
                    reason: err.message
                });
                return next(new Error("Authentication error: Invalid or expired token."));
            }

            if (!user) return next(new Error("Authentication error: Invalid or expired token."));

            // Sama seperti authMiddleware HTTP: handshake tidak boleh melewati
            // batas absolut sesi walau access token masih valid 15 menit.
            if (
                sessionStartedAt &&
                Math.floor(Date.now() / 1000) >=
                    sessionStartedAt + SESSION_ABSOLUTE_TTL_SECONDS
            ) {
                socket.emit("session_expired", {
                    message: "Sesi maksimum 10 jam telah berakhir. Silakan login kembali.",
                    reason: "session-absolute-expired",
                });
                return next(new Error("Authentication error: Session expired."));
            }

            // B. Ambil Data User dari DB Lokal (Prisma)
            const localUser = await getPrisma().user.findUnique({
                where: { id: user.id },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    isSuperAdmin: true,
                    profilePictureUrl: true, // Ambil path relatif dari DB
                    userStatus: true,
                    deletedAt: true,
                },
            });

            if (!localUser) return next(new Error("Authentication error: User not found in local DB."));

            // Status akun harus diperiksa saat handshake, bukan hanya saat
            // refresh HTTP. Socket yang dibuka sebelum suspend tetap
            // diputus oleh admin via room user:<id>.
            if (localUser.deletedAt) {
                socket.emit("session_expired", {
                    message: "Akun ini telah dinonaktifkan. Silakan hubungi administrator.",
                    reason: "account-deleted",
                });
                return next(new Error("Authentication error: Account disabled."));
            }

            if (
                localUser.userStatus &&
                localUser.userStatus !== "ACTIVE" &&
                localUser.userStatus !== "FREE"
            ) {
                socket.emit("session_expired", {
                    message: `Akun Anda telah ${localUser.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}. Hubungi admin untuk informasi lebih lanjut.`,
                    reason: "account-inactive",
                });
                return next(new Error("Authentication error: Account inactive."));
            }

            // 🔥 [LANGKAH KUNCI] Mutasi path relatif menjadi Full URL Public
            // Menggunakan helper yang sudah terhubung dengan supabaseAdmin config
            localUser.profilePictureUrl = formatAvatarUrl(localUser.profilePictureUrl);

            // Simpan user object ke socket session
            socket.user = localUser;
            socket.data.user = localUser;
            socket.data.sessionStartedAt = sessionStartedAt;

            next();

        } catch (err) {
            logger.error(`[Socket Auth] Internal Error: ${err.message}`);
            return next(new Error("Authentication error: Internal Server Error."));
        }
    });

    // --- 3. EVENT HANDLERS ---
    io.on("connection", (socket) => {
        // Room per user dipakai admin/security untuk memutus semua koneksi
        // user saat akun disuspend, dihapus, atau tokennya dicabut.
        if (socket.user?.id) {
            socket.join(`user:${socket.user.id}`);
        }

        // Putuskan socket yang sudah melewati batas absolut 10 jam. Tanpa
        // timer ini, koneksi yang dibuka sebelum batas tetap hidup walau
        // access token sudah tidak boleh dipakai HTTP.
        const sessionStartedAt = Number(socket.data.sessionStartedAt);
        if (sessionStartedAt) {
            const remainingMs =
                sessionStartedAt * 1000 +
                SESSION_ABSOLUTE_TTL_SECONDS * 1000 -
                Date.now();

            if (remainingMs <= 0) {
                socket.emit("session_expired", {
                    message: "Sesi maksimum 10 jam telah berakhir. Silakan login kembali.",
                    reason: "session-absolute-expired",
                });
                socket.disconnect(true);
                return;
            }

            const expiryTimer = setTimeout(() => {
                socket.emit("session_expired", {
                    message: "Sesi maksimum 10 jam telah berakhir. Silakan login kembali.",
                    reason: "session-absolute-expired",
                });
                socket.disconnect(true);
            }, remainingMs);

            socket.once("disconnect", () => clearTimeout(expiryTimer));
        }

        // A. EVENT JOIN ROOM
        socket.on("join_room", async (documentId) => {
            if (!documentId || typeof documentId !== "string") return;

            try {
                const doc = await getPrisma().document.findFirst({
                    where: { id: documentId, deletedAt: null },
                    select: { id: true, userId: true, groupId: true },
                });
                if (!doc) return;

                const isOwner = String(doc.userId) === String(socket.user.id);
                let hasAccess = isOwner;
                if (!hasAccess && doc.groupId) {
                    const member = await getPrisma().groupMember.findFirst({
                        where: { groupId: doc.groupId, userId: socket.user.id },
                        select: { id: true },
                    });
                    hasAccess = Boolean(member);
                }
                if (!hasAccess) {
                    const signer = await getPrisma().groupDocumentSigner.findFirst({
                        where: { documentId: doc.id, userId: socket.user.id },
                        select: { id: true },
                    });
                    hasAccess = Boolean(signer);
                }
                if (!hasAccess) {
                    logger.warn(`[Socket] Akses join_room ditolak untuk user=${socket.user.id} doc=${documentId}`);
                    return;
                }
            } catch (error) {
                logger.error(`[Socket] Error verifying join_room access: ${error.message}`);
                return;
            }

            socket.join(documentId);

            // 1. Beri tahu user LAIN (Kirim Full URL)
            socket.to(documentId).emit("user_joined", {
                userId: socket.user.id,
                userName: socket.user.name,
                profilePictureUrl: socket.user.profilePictureUrl,
                joinedAt: new Date()
            });

            // 2. Beri tahu user BARU tentang user LAMA
            //
            // [BE-10] `fetchSockets()` adalah cross-cluster query (broadcast
            //   pubsub query lalu await semua reply) — biaya signifikan untuk
            //   multi-instance dengan Redis adapter. Cache hasil per-room di
            //   Redis dengan TTL pendek (5 detik) supaya burst join (mis. 10
            //   user buka dokumen bersamaan) hanya 1× fetchSockets, sisanya
            //   cache hit.
            //
            //   TTL pendek = trade-off: kalau ada user yang join/leave dalam
            //   5 detik tersebut, list yang di-emit ke user baru bisa stale.
            //   Tapi `user_joined` / `user_left` event tetap di-broadcast
            //   real-time, jadi UI akan sync ulang dengan cepat.
            try {
                const cacheKey = `room:users:${documentId}`;
                const cachedUsers = await get(cacheKey);
                let uniqueUsers;

                if (cachedUsers) {
                    // Cache hit — parse + filter user yang join sekarang dari list
                    const parsed = JSON.parse(cachedUsers);
                    uniqueUsers = parsed.filter(
                        (u) => String(u.userId) !== String(socket.user.id),
                    );
                } else {
                    // Cache miss — query cross-cluster
                    const sockets = await io.in(documentId).fetchSockets();

                    const existingUsers = sockets
                        .map(s => {
                            const u = s.data.user || s.user;
                            if (!u) return null;

                            return {
                                userId: u.id,
                                userName: u.name,
                                profilePictureUrl: u.profilePictureUrl // Sudah Full URL
                            };
                        })
                        .filter(u => u && u.userId);

                    // Deduplikasi User
                    const dedupedUsers = [];
                    const seenIds = new Set();
                    for (const u of existingUsers) {
                        if (!seenIds.has(u.userId)) {
                            seenIds.add(u.userId);
                            dedupedUsers.push(u);
                        }
                    }

                    // Cache full list (termasuk user saat ini supaya next join
                    // dalam 5 detik tinggal filter — single source of truth).
                    await set(cacheKey, dedupedUsers, 5);

                    // Filter user yang sedang join sekarang dari emit
                    uniqueUsers = dedupedUsers.filter(
                        (u) => String(u.userId) !== String(socket.user.id),
                    );
                }

                socket.emit("current_room_users", uniqueUsers);

            } catch (error) {
                logger.error(`[Socket] Gagal fetch sockets: ${error.message}`);
            }
        });

        // B. EVENT DRAG SIGNATURE
        socket.on("drag_signature", (data) => {
            socket.to(data.documentId).emit("update_signature_position", data);
        });

        // C. EVENT LEAVE ROOM
        socket.on("leave_room", (documentId) => {
            socket.leave(documentId);
            socket.to(documentId).emit("user_left", { userId: socket.user.id });
        });

        // D. EVENT TRIGGER RELOAD
        socket.on("trigger_reload", (documentId) => {
            socket.to(documentId).emit("refetch_data");
        });

        // E. EVENT ADD SIGNATURE LIVE
        socket.on("add_signature_live", (data) => {
            socket.to(data.documentId).emit("add_signature_live", data.signature);
        });

        // F. EVENT REMOVE SIGNATURE LIVE
        socket.on("remove_signature_live", (data) => {
            socket.to(data.documentId).emit("remove_signature_live", data.signatureId);
        });

        // ✅ [BARU] G. EVENT SIGNATURE SAVED - Memberitahu user lain saat tanda tangan disimpan
        socket.on("signature_saved", (data) => {
            const payload = {
                userId: socket.user.id,
                userName: socket.user.name,
                profilePictureUrl: socket.user.profilePictureUrl,
                message: `${socket.user.name} telah menandatangani dokumen!`,
                savedAt: new Date()
            };

            // Broadcast ke document room (untuk signing page)
            socket.to(data.documentId).emit("signature_saved", payload);

            // Broadcast ke group rooms (untuk group detail page)
            // Socket yang join group room akan menerima notifikasi ini
            for (const room of socket.rooms) {
                if (room.startsWith('group_')) {
                    socket.to(room).emit("signature_saved", payload);
                }
            }
        });

        // H. EVENT CURSOR MOVE
        socket.on("cursor_move", (data) => {
            const cursorData = {
                ...data,
                userId: socket.user.id,
                userName: socket.user.name,
            };
            socket.to(data.documentId).emit("cursor_move", cursorData);
        });

        // I. EVENT JOIN GROUP ROOM
        socket.on("join_group_room", async (groupId) => {
            try {
                const gId = parseInt(groupId);
                const isMember = await getPrisma().groupMember.findFirst({
                    where: { groupId: gId, userId: socket.user.id }
                });
                if (isMember) {
                    socket.join(`group_${gId}`);
                }
            } catch (error) {
                logger.error(`[Socket] Error joining group room: ${error.message}`);
            }
        });

        // ✅ [BARU] I2. EVENT DOCUMENT FINALIZED - Admin memberitahu semua anggota
        socket.on("document_finalized", (data) => {
            const gId = parseInt(data.groupId);
            const payload = {
                action: 'finalized',
                documentId: data.documentId || null,
                title: data.title || '',
                userId: socket.user.id,
                userName: socket.user.name,
                message: `${socket.user.name} telah memfinalisasi dokumen "${data.title || ''}"!`,
            };
            // Broadcast ke group room
            socket.to(`group_${gId}`).emit("group_document_update", payload);
            // Broadcast ke document room juga (untuk user di signing page)
            if (data.documentId) {
                socket.to(data.documentId).emit("group_document_update", payload);
            }
        });

        // J. EVENT LEAVE GROUP ROOM
        socket.on("leave_group_room", (groupId) => {
            socket.leave(`group_${groupId}`);
        });

        // K. EVENT DISCONNECT
        socket.on("disconnect", () => {
            // Cleanup jika perlu
        });
    });
};
