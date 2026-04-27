import prisma from '../config/prismaClient.js';
import jwt from 'jsonwebtoken';
import { createClient } from 'redis';
import { createAdapter } from '@socket.io/redis-adapter';
import { getRedisClient } from '../config/redisClient.js';


// ✅ Import Bucket Name dari config terpusat
import { supabaseBucket } from '../config/supabaseAdmin.js';

// Ambil URL Project dari Env (Masih diperlukan untuk merakit URL string)
const REDIS_URL = process.env.REDIS_URL;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_BUCKET = "avatar";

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
    if (!SUPABASE_URL || !supabaseBucket) {
        console.warn("⚠️ SUPABASE_URL atau supabaseBucket belum terkonfigurasi dengan benar.");
        // Fallback: kembalikan path aslinya daripada error
        return path;
    }

    // 4. Rakit URL
    // Format: [PROJECT_URL]/storage/v1/object/public/[NAMA_BUCKET]/[PATH_FILE]
    return `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${path}`;
};

export const initSocket = (io) => {
    // 🔧 [DEBUG] Log status koneksi Redis
    const hasUpstash = !!process.env.UPSTASH_REDIS_REST_URL;
    const hasRedisUrl = !!REDIS_URL;
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('🔧 [REDIS] Upstash REST:', hasUpstash ? '✅ Connected' : '❌ Not Set');
    console.log('🔧 [REDIS] Socket Adapter (TCP):', hasRedisUrl ? '✅ Available' : '⚠️ Using Memory');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    // --- 1. SETUP REDIS ADAPTER (Hanya jika ada REDIS_URL untuk koneksi TCP) ---
    // Socket.IO Adapter membutuhkan koneksi TCP standar (bukan REST API)
    // Upstash REST tidak bisa digunakan untuk pub/sub adapter
    if (REDIS_URL) {
        console.log('🚀 Mendeteksi REDIS_URL, setup Socket.IO Redis Adapter...');
        const pubClient = createClient({
            url: REDIS_URL,
            socket: {
                tls: REDIS_URL.startsWith('rediss://'),
                rejectUnauthorized: false
            }
        });
        const subClient = pubClient.duplicate();

        pubClient.on('error', (err) => console.error('❌ Redis Pub Client Error:', err));
        subClient.on('error', (err) => console.error('❌ Redis Sub Client Error:', err));

        Promise.all([pubClient.connect(), subClient.connect()])
            .then(async () => {
                io.adapter(createAdapter(pubClient, subClient));
                console.log('✅ Redis Adapter Terhubung (Mode Cluster Siap)');
            })
            .catch((error) => {
                console.error('⚠️ Gagal connect Redis Adapter, fallback ke Memory:', error);
            });
    } else {
        console.log('☕ Socket.IO: Menggunakan RAM (Memory Adapter) — cocok untuk single server');
    }

    // --- 1b. TEST UPSTASH DATA CONNECTION ---
    const redis = getRedisClient();
    if (redis) {
        redis.set('DIGISIGN_STATUS', 'Upstash Connected - ' + new Date().toISOString())
            .then(() => console.log('📝 Test Key [DIGISIGN_STATUS] berhasil ditulis ke Upstash'))
            .catch((err) => console.error('⚠️ Gagal menulis test key ke Upstash:', err.message));
    }

    // --- 2. MIDDLEWARE AUTH (LocalStorage / Bearer Token) ---
    // Token dikirim dari frontend via socket.handshake.auth.token (dari localStorage)
    // Konsisten dengan authMiddleware.js yang membaca dari Authorization: Bearer header
    io.use(async (socket, next) => {
        try {
            let accessToken = null;

            // PRIMARY: Token dari handshake auth (frontend kirim dari localStorage)
            if (socket.handshake.auth?.token) {
                accessToken = socket.handshake.auth.token;
            }

            // FALLBACK: Token dari query param (untuk compatibility)
            if (!accessToken && socket.handshake.query?.token) {
                accessToken = socket.handshake.query.token;
            }

            if (!accessToken) {
                return next(new Error("Authentication error: Access token missing. Kirim token via handshake.auth.token."));
            }

            // Validasi JWT Token
            let user = null;

            try {
                const secret = process.env.ACCESS_TOKEN_SECRET || "super-secret-key-123";
                const decoded = jwt.verify(accessToken, secret);
                if (decoded?.userId) {
                    user = { id: decoded.userId };
                }
            } catch (err) {
                console.error("❌ [Socket Auth] JWT Verification failed:", err.message);
                socket.emit("session_expired", {
                    message: "Sesi Anda telah berakhir. Silakan login kembali.",
                    reason: err.message
                });
                return next(new Error("Authentication error: Invalid or expired token."));
            }

            if (!user) return next(new Error("Authentication error: Invalid or expired token."));

            // B. Ambil Data User dari DB Lokal (Prisma)
            const localUser = await prisma.user.findUnique({
                where: { id: user.id },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    isSuperAdmin: true,
                    profilePictureUrl: true, // Ambil path relatif dari DB
                },
            });

            if (!localUser) return next(new Error("Authentication error: User not found in local DB."));

            // 🔥 [LANGKAH KUNCI] Mutasi path relatif menjadi Full URL Public
            // Menggunakan helper yang sudah terhubung dengan supabaseAdmin config
            localUser.profilePictureUrl = formatAvatarUrl(localUser.profilePictureUrl);

            // Simpan user object ke socket session
            socket.user = localUser;
            socket.data.user = localUser;

            next();

        } catch (err) {
            console.error("[Socket Auth] Internal Error:", err.message);
            return next(new Error("Authentication error: Internal Server Error."));
        }
    });

    // --- 3. EVENT HANDLERS ---
    io.on("connection", (socket) => {
        // console.log(`🟢 User Connected: ${socket.user.name}`);

        // A. EVENT JOIN ROOM
        socket.on("join_room", async (documentId) => {
            socket.join(documentId);

            // 1. Beri tahu user LAIN (Kirim Full URL)
            socket.to(documentId).emit("user_joined", {
                userId: socket.user.id,
                userName: socket.user.name,
                profilePictureUrl: socket.user.profilePictureUrl,
                joinedAt: new Date()
            });

            // 2. Beri tahu user BARU tentang user LAMA
            try {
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
                    .filter(u => u && u.userId && String(u.userId) !== String(socket.user.id));

                // Deduplikasi User
                const uniqueUsers = [];
                const seenIds = new Set();
                for (const u of existingUsers) {
                    if (!seenIds.has(u.userId)) {
                        seenIds.add(u.userId);
                        uniqueUsers.push(u);
                    }
                }

                socket.emit("current_room_users", uniqueUsers);

            } catch (error) {
                console.error("Gagal fetch sockets:", error);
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

            // [FIX #1.1] Broadcast ke group room SPESIFIK berdasarkan data.groupId,
            // bukan loop semua rooms — mencegah user menerima event 2x.
            if (data.groupId) {
                const gId = parseInt(data.groupId);
                socket.to(`group_${gId}`).emit("signature_saved", payload);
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
                const isMember = await prisma.groupMember.findFirst({
                    where: { groupId: gId, userId: socket.user.id }
                });
                if (isMember) {
                    socket.join(`group_${gId}`);
                }
            } catch (error) {
                console.error("Error joining group room:", error);
            }
        });

        // ✅ [BARU] I2. EVENT DOCUMENT FINALIZED - Admin memberitahu semua anggota
        socket.on("document_finalized", (data) => {
            const gId = parseInt(data.groupId);
            const payload = {
                action: 'finalized',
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
            // [FIX #1.4] Broadcast user_left ke semua rooms yang di-join socket ini
            // agar online indicator tidak stale (tetap hijau padahal sudah offline)
            for (const room of socket.rooms) {
                // Skip room socket sendiri (socket.id)
                if (room === socket.id) continue;
                socket.to(room).emit("user_left", { userId: socket.user?.id });
            }
        });
    });
};