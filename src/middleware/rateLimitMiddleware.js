import rateLimit, { MemoryStore } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { getClient, isReady } from "../lib/cache.js";
import { getRealIpAddress } from "../utils/requestHelper.js";
import logger from "../utils/logger.js";

/**
 * Dynamic Redis Store adapter untuk express-rate-limit.
 * - Secara otomatis mengaktifkan RedisStore begitu Redis client siap (setelah initCache).
 * - Fallback secara aman ke MemoryStore lokal bila Redis belum ready atau down.
 * - Menjamin sinkronisasi rate limiting multi-instance di production tanpa masalah race condition saat import.
 */
class DynamicRedisStore {
  constructor({ prefix }) {
    this.prefix = prefix;
    this.memoryStore = new MemoryStore();
    this.redisStore = null;
    this.options = null;
  }

  init(options) {
    this.options = options;
    this.memoryStore.init(options);
  }

  _getStore() {
    if (isReady()) {
      const client = getClient();
      if (client && !this.redisStore) {
        try {
          this.redisStore = new RedisStore({
            sendCommand: (...args) => client.sendCommand(args),
            prefix: this.prefix,
          });
          if (this.options) {
            this.redisStore.init(this.options);
          }
        } catch (err) {
          logger.warn(`[RateLimit] Gagal inisialisasi RedisStore (${this.prefix}): ${err.message}`);
          this.redisStore = null;
        }
      }
      if (this.redisStore) return this.redisStore;
    }
    return this.memoryStore;
  }

  async increment(key) {
    try {
      return await this._getStore().increment(key);
    } catch (err) {
      logger.warn(`[RateLimit] Error pada store increment (${this.prefix}): ${err.message}`);
      return await this.memoryStore.increment(key);
    }
  }

  async decrement(key) {
    try {
      return await this._getStore().decrement(key);
    } catch (_err) {
      return await this.memoryStore.decrement(key);
    }
  }

  async resetKey(key) {
    try {
      return await this._getStore().resetKey(key);
    } catch (_err) {
      return await this.memoryStore.resetKey(key);
    }
  }

  async resetAll() {
    try {
      return await this._getStore().resetAll();
    } catch (_err) {
      return await this.memoryStore.resetAll();
    }
  }
}

/**
 * Handler Khusus saat User Terkena Limit
 * Standard API menggunakan HTTP 429 dengan format JSON terstruktur
 */
const rateLimitHandler = (req, res, next, options) => {
  return res.status(options.statusCode).json({
    status: "fail",
    code: "RATE_LIMIT_EXCEEDED",
    message: options.message,
    retryAfter: Math.ceil(options.windowMs / 1000), // Seconds
  });
};

/**
 * Rate Limiter Khusus Untuk Authentication (Login, Register, Forgot Password).
 * Membatasi setiap IP Address hanya boleh mencoba 5 kali per 15 Menit.
 * Menggunakan getRealIpAddress untuk mencegah bypass via rotasi header IP.
 */
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 menit referensi waktu
  max: 5, // Maksimal percobaan per IP (5 kali per 15 menit)
  message: "Terlalu banyak percobaan masuk/daftar. Silakan coba lagi setelah 15 menit untuk alasan keamanan.",
  standardHeaders: true, // Return X-RateLimit-* headers di Response
  legacyHeaders: false, // Disable X-RateLimit-* headers lama
  keyGenerator: (req) => getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:auth:" }),
});

/**
 * Rate Limiter Khusus Untuk Unggah Dokumen.
 * Membatasi setiap user (atau IP) hanya boleh mengunggah 20 file per Jam.
 * Mencegah penyalahgunaan kapasitas penyimpanan (Spam Upload).
 */
export const documentUploadRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 Jam
  max: 20, // Maksimal 20 unggahan per jam
  message: "Batas unggah dokumen tercapai (20 file/jam). Silakan tinggalkan aplikasi sejenak dan coba lagi nanti.",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:docupload:" }),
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
  keyGenerator: (req) => req.user?.id || getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:pkgupload:" }),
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
  keyGenerator: (req) => getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:refresh:" }),
});

/**
 * Rate Limiter Untuk Endpoint Verifikasi Publik (QR scan, PIN unlock, file hash check).
 * Endpoint publik (tanpa auth) yang potensial di-abuse via UUID acak.
 * 30 req/menit per IP.
 */
export const verificationRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 menit
  max: 30, // 30 req/menit per IP
  message: "Terlalu banyak permintaan verifikasi. Tunggu sebentar lalu coba lagi.",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:verify:" }),
});

/**
 * Rate limiter upload avatar. Hanya dijalankan bila request benar-benar
 * membawa file, sehingga edit profil teks tidak ikut terkena batas upload.
 * 5 upload per jam per user.
 */
export const avatarUploadRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: "Batas unggah foto profil tercapai (5 upload/jam). Silakan coba lagi nanti.",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:avatarupload:" }),
});

export const conditionalAvatarUploadRateLimiter = (req, res, next) => {
  if (!req.file) return next();
  return avatarUploadRateLimiter(req, res, next);
};

/**
 * Rate limiter endpoint tour progress. Mencegah write amplification ke
 * kolom JSON tourProgress. 30 request/menit per user.
 */
export const tourProgressRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: "Terlalu banyak pembaruan tour. Tunggu sebentar lalu coba lagi.",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:tourprogress:" }),
});

/**
 * Rate limiter pembuatan laporan user: 5 per jam dan 20 per hari.
 */
export const userReportHourlyRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: "Batas pengiriman laporan tercapai (5 laporan/jam). Silakan coba lagi nanti.",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:reporthourly:" }),
});

export const userReportDailyRateLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 20,
  message: "Batas pengiriman laporan harian tercapai (20 laporan/hari).",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:reportdaily:" }),
});

/**
 * Rate limiter mutasi signing job (retry / cancel) agar tidak di-spam membanjiri
 * worker thread pool PDF & Backblaze B2 (`PA-02`). 15 aksi / 5 menit per user.
 */
export const signingJobMutationRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 15,
  message: "Terlalu banyak permintaan retry/cancel job. Silakan tunggu sebentar.",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:jobmut:" }),
});

/**
 * Rate limiter upload signature asset (TTD/paraf/stempel). 20 upload/jam per user (`PA-03`).
 */
export const signatureAssetUploadRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: "Batas unggah signature asset tercapai (20 upload/jam). Silakan coba lagi nanti.",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || getRealIpAddress(req),
  handler: rateLimitHandler,
  store: new DynamicRedisStore({ prefix: "rl:assetupload:" }),
});
