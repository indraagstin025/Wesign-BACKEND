import rateLimit, { ipKeyGenerator } from "express-rate-limit";

/**
 * Handler Khusus saat User Terkena Limit
 * Standard API menggunakan error 429
 */
const rateLimitHandler = (req, res, next, options) => {
  return res.status(options.statusCode).json({
    status: "error",
    message: options.message,
    retryAfter: Math.ceil(options.windowMs / 1000), // Seconds
  });
};

/**
 * Rate Limiter Khusus Untuk Authentication (Login, Register).
 * Membatasi setiap IP Address hanya boleh mencoba 5 kali per 15 Menit.
 */
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 menit referensi waktu
  max: 5, // Maksimal percobaan per IP (5 kali per 15 menit)
  message: "Terlalu banyak percobaan masuk/daftar. Silakan coba lagi setelah 15 menit untuk alasan keamanan.",
  standardHeaders: true, // Return X-RateLimit-* headers di Response
  legacyHeaders: false, // Disable X-RateLimit-* headers lama
  handler: rateLimitHandler,
});

/**
 * Rate Limiter Khusus Untuk Unggah Dokumen.
 * Membatasi setiap IP Address hanya boleh mengunggah 20 file per Jam.
 * Mencegah penyalahgunaan kapasitas penyimpanan (Spam Upload).
 */
export const documentUploadRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 Jam
  max: 20, // Maksimal 20 unggahan per jam
  message: "Batas unggah dokumen tercapai (20 file/jam). Silakan tinggalkan aplikasi sejenak dan coba lagi nanti.",
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimitHandler,
  // [FIX SECURITY-L8] Limiter berjalan per-user (post-auth) bila tersedia,
  // fallback ke IP. Mencegah bypass via rotasi IP / proxy pool untuk endpoint
  // yang sudah ber-auth. Endpoint upload dokumen selalu di-protect authMiddleware.
  keyGenerator: (req) => req.user?.id || ipKeyGenerator(req.ip),
});

/**
 * Rate limiter khusus upload paket. Endpoint ini bisa menerima banyak file
 * dalam satu request, jadi limit dibuat lebih ketat daripada upload dokumen
 * tunggal agar storage dan CPU validasi PDF tidak mudah dibanjiri.
 */
export const packageUploadRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: "Batas upload paket tercapai (10 request/jam). Silakan coba lagi nanti.",
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimitHandler,
  keyGenerator: (req) => req.user?.id || ipKeyGenerator(req.ip),
});

/**
 * Rate Limiter Khusus Untuk Refresh Token.
 * Membatasi setiap IP Address hanya boleh melakukan refresh token 10 kali per Menit.
 * Mencegah brute force attacks pada endpoint refresh token.
 */
export const refreshTokenRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 menit
  max: 10, // Maksimal 10 refresh attempts per menit per IP
  message: "Terlalu banyak percobaan refresh token. Silakan coba lagi setelah beberapa saat.",
  standardHeaders: true,
  legacyHeaders: false,
  // [FIX SECURITY-L4] Header bypass `x-skip-rate-limit` dihapus. Sebelumnya
  // skip() mengembalikan true bila NODE_ENV === "development" DAN header
  // tersebut diset. Bila NODE_ENV salah set di production (config drift),
  // attacker dapat bypass limiter dan brute force refresh-token. Bypass
  // dev-only sebaiknya dilakukan di tooling test (mock limiter), bukan
  // di-bake ke binary production.
  handler: rateLimitHandler,
});

/**
 * [BE-22] Rate Limiter Untuk Endpoint Verifikasi Publik (QR scan, PIN unlock,
 *   file hash check). Endpoint publik (tanpa auth) yang potensial di-abuse
 *   via UUID acak — setiap miss = 3× DB query worst case (BE-3 discovery
 *   mode). BE-3 cache sudah skip 2/3 round-trip pada repeat verify, tapi
 *   first-time miss tetap mahal — perlu rate limit per IP supaya brute force
 *   UUID tidak membanjiri DB.
 *
 *   30 req/menit = ~1 verify per 2 detik. User normal yang scan QR + unlock
 *   PIN + verify file dalam 1 sesi = ~3-5 request, jauh di bawah limit.
 *   Attacker yang spam UUID acak akan ter-blok.
 *
 *   Pakai `ipKeyGenerator` karena endpoint publik, tidak ada `req.user`.
 */
export const verificationRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 menit
  max: 30, // 30 req/menit per IP
  message: "Terlalu banyak permintaan verifikasi. Tunggu sebentar lalu coba lagi.",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  handler: rateLimitHandler,
});
