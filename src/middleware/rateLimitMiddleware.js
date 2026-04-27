import rateLimit from "express-rate-limit";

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
  max: 20, // Maksimal percobaan per IP (5 kali per 15 menit)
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
  handler: rateLimitHandler,
  skip: (req) => {
    // Skip rate limit untuk development environment jika header x-skip-rate-limit di-set
    return process.env.NODE_ENV === "development" && req.headers["x-skip-rate-limit"] === "true";
  },
});
