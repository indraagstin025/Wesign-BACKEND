/**
 * @file csrfMiddleware.js
 * @description Middleware untuk CSRF (Cross-Site Request Forgery) protection.
 * Validates CSRF token di setiap POST/PUT/DELETE/PATCH request.
 *
 * ## Flow
 * 1. Frontend ambil CSRF token dari `/auth/me` endpoint (bersama userId).
 * 2. Frontend kirim token di header `X-CSRF-Token` pada setiap modifying request.
 * 3. Middleware ini validate token sebelum request diproses.
 *
 * ## [M-2] User Binding
 *
 * Token CSRF di-bind ke `userId` saat generate. Saat validasi, middleware
 * memastikan token yang dikirim memang milik user yang authenticated saat itu.
 * Mencegah skenario di mana token user A (yang somehow leaked) dipakai oleh
 * request authenticated sebagai user B.
 *
 * ## [BE-13] Persistence: Redis (multi-instance ready)
 *
 * Sebelumnya pakai in-memory `Map` — multi-instance broken (token issued di
 * instance A tidak valid di instance B → user perlu refresh /auth/me).
 *
 * Sekarang pakai Redis dengan auto-expire via TTL:
 * - `set(csrf:{token}, {userId, issuedAt}, TTL)` saat generate
 * - `get(csrf:{token})` saat validate
 * - `del(csrf:{token})` saat invalidate (single)
 * - `SCAN csrf:user:{userId}:* + DEL` saat invalidate user tokens (logout)
 *
 * Plus mempertahankan in-memory fallback bila Redis tidak tersedia atau
 * gagal — dev environment tetap bisa run, dan production tidak crash kalau
 * Redis sempat down (degrade gracefully ke single-instance behavior).
 *
 * ## Key Pattern
 *
 * - `csrf:{token}` → JSON `{ userId, issuedAt }` dengan TTL 24 jam
 * - `csrf:user:{userId}:{token}` → "1" (lookup index untuk invalidateUserTokens)
 *   Pakai 2 key per token supaya bisa SCAN by userId tanpa harus iterate
 *   semua token.
 */

import crypto from "crypto";
import jwt from "jsonwebtoken";
import AuthError from "../errors/AuthError.js";
import { set, getJSON, invalidate as cacheInvalidate, invalidatePattern, isReady } from "../lib/cache.js";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;

/**
 * Decode JWT dari Authorization header untuk dapat userId.
 * Tidak melempar bila gagal — caller akan handle kasus userId null.
 * @private
 */
const _decodeUserIdFromAuthHeader = (req) => {
  if (!ACCESS_TOKEN_SECRET) return null;
  const authHeader = req.headers.authorization || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  try {
    const decoded = jwt.verify(match[1], ACCESS_TOKEN_SECRET);
    return decoded?.userId ? String(decoded.userId) : null;
  } catch {
    return null;
  }
};

/**
 * In-memory fallback bila Redis tidak tersedia.
 * Sama struktur dengan implementasi lama (Map<token, {userId, issuedAt, expiresAt}>).
 */
const memoryStore = new Map();

const CSRF_TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24 jam
const CSRF_TOKEN_TTL_MS = CSRF_TOKEN_TTL_SECONDS * 1000;

/**
 * Cleanup expired CSRF tokens setiap 10 menit.
 * Hanya dipakai untuk in-memory fallback. Redis auto-expire via TTL.
 */
setInterval(
  () => {
    const now = Date.now();
    for (const [token, data] of memoryStore.entries()) {
      if (data.expiresAt < now) {
        memoryStore.delete(token);
      }
    }
  },
  10 * 60 * 1000,
);

const cacheKey = (token) => `csrf:${token}`;
const userIndexKey = (userId, token) => `csrf:user:${userId}:${token}`;

/**
 * Generate dan store CSRF token bound ke userId.
 *
 * [BE-13] Async sekarang (sebelumnya sync). Caller yang sudah dalam fungsi
 *   async (mis. `authController.me` via asyncHandler) tinggal tambah `await`.
 *
 * [M-2] Token "milik" satu user saja — saat validate, kita cek user yang
 *   authenticated sama dengan user saat issue.
 *
 * @param {string} userId - ID user yang request token (dari `req.user.id`).
 * @returns {Promise<string>} CSRF token (hex string 64 chars).
 */
export const generateCsrfToken = async (userId) => {
  if (!userId) {
    throw new Error("generateCsrfToken: userId wajib disediakan untuk binding.");
  }

  const token = crypto.randomBytes(32).toString("hex");
  const safeUserId = String(userId);
  const issuedAt = Date.now();

  if (isReady()) {
    // Primary: Redis. 2 key per token supaya invalidateUserTokens efisien.
    await Promise.all([
      set(cacheKey(token), { userId: safeUserId, issuedAt }, CSRF_TOKEN_TTL_SECONDS),
      set(userIndexKey(safeUserId, token), "1", CSRF_TOKEN_TTL_SECONDS),
    ]);
  } else {
    // Fallback: in-memory.
    memoryStore.set(token, {
      userId: safeUserId,
      issuedAt,
      expiresAt: issuedAt + CSRF_TOKEN_TTL_MS,
    });
  }

  return token;
};

/**
 * CSRF Token Validation Middleware.
 *
 * [BE-13] Async — pakai `asyncHandler` agar caller tidak perlu wrap.
 *
 * Skip untuk GET, HEAD, OPTIONS requests.
 * Validate untuk POST, PUT, DELETE, PATCH requests.
 */
export const csrfValidation = async (req, res, next) => {
  // Skip CSRF check untuk GET, HEAD, OPTIONS (safe methods)
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return next();
  }

  // Skip CSRF check untuk public endpoints (tanpa autentikasi).
  // /auth/refresh-token di-skip karena dipakai saat token refresh (catch-22).
  const publicPaths = [
    "/api/auth/register",
    "/api/auth/login",
    "/api/auth/forgot-password",
    "/api/auth/reset-password",
    "/api/auth/refresh-token",
  ];
  if (publicPaths.some((path) => req.path.startsWith(path))) {
    return next();
  }

  const csrfToken = req.headers["x-csrf-token"];

  if (!csrfToken) {
    return next(AuthError.InvalidToken("CSRF token hilang. Header X-CSRF-Token diperlukan."));
  }

  let tokenData = null;

  try {
    if (isReady()) {
      // Primary: Redis lookup
      tokenData = await getJSON(cacheKey(csrfToken));
    } else {
      // Fallback: in-memory lookup (single instance)
      const cached = memoryStore.get(csrfToken);
      if (cached) {
        if (cached.expiresAt < Date.now()) {
          memoryStore.delete(csrfToken);
          // expired — leave tokenData null
        } else {
          tokenData = { userId: cached.userId, issuedAt: cached.issuedAt };
        }
      }
    }
  } catch (err) {
    // Cache error — fail-closed (reject token) untuk security
    console.warn("[csrf] Lookup error:", err.message);
    return next(AuthError.InvalidToken("Sistem CSRF tidak tersedia, coba lagi sebentar."));
  }

  if (!tokenData) {
    return next(AuthError.InvalidToken("CSRF token tidak valid atau kadaluarsa."));
  }

  // [M-2] Verifikasi token milik user yang authenticated saat ini.
  //
  // csrfValidation berjalan global (sebelum authMiddleware route-level), jadi
  // `req.user` mungkin belum ter-set. Decode userId langsung dari Authorization
  // header untuk lakukan binding check.
  //
  // Bila tidak ada/invalid Authorization header, fail-safe → skip binding check.
  // Token tetap valid via TTL. Auth check sebenarnya tetap di authMiddleware
  // route-level setelah CSRF middleware ini lewat.
  const authenticatedUserId = req.user?.id ? String(req.user.id) : _decodeUserIdFromAuthHeader(req);
  if (authenticatedUserId && authenticatedUserId !== tokenData.userId) {
    return next(AuthError.InvalidToken("CSRF token tidak terkait dengan user saat ini."));
  }

  next();
};

/**
 * Invalidate CSRF token setelah digunakan (optional, untuk extra security).
 * Bisa di-enable untuk one-time-use tokens.
 *
 * [BE-13] Async sekarang.
 */
export const invalidateCsrfToken = async (token) => {
  if (!token) return;

  if (isReady()) {
    // Hapus key utama. Index user akan auto-expire via TTL (kita tidak
    // tahu userId di sini tanpa lookup tambahan — accept stale index).
    await cacheInvalidate(cacheKey(token));
  } else {
    memoryStore.delete(token);
  }
};

/**
 * Invalidate semua token milik user tertentu.
 * Berguna saat logout / password reset / suspicious activity.
 *
 * [BE-13] Async + Redis SCAN-based invalidation.
 *
 * @param {string} userId
 * @returns {Promise<number>} Jumlah token yang di-invalidate.
 */
export const invalidateUserTokens = async (userId) => {
  const safeUserId = String(userId);

  if (isReady()) {
    // SCAN semua index keys csrf:user:{userId}:* lalu hapus key utamanya juga
    const indexPattern = `csrf:user:${safeUserId}:*`;
    let count = 0;

    try {
      // Pertama, ambil semua token via index
      const { getClient } = await import("../lib/cache.js");
      const client = getClient();
      if (!client) return 0;

      const tokensToDelete = [];
      for await (const key of client.scanIterator({ MATCH: indexPattern, COUNT: 100 })) {
        const keys = Array.isArray(key) ? key : [key];
        for (const k of keys) {
          // key format: csrf:user:{userId}:{token}
          const parts = k.split(":");
          const token = parts[parts.length - 1];
          tokensToDelete.push(cacheKey(token));
        }
      }

      // Hapus semua key utama + index keys
      const idxDeleted = await invalidatePattern(indexPattern);
      if (tokensToDelete.length > 0) {
        await client.del(tokensToDelete);
      }
      count = Math.max(idxDeleted, tokensToDelete.length);
    } catch (err) {
      console.warn("[csrf] invalidateUserTokens fail:", err.message);
    }
    return count;
  }

  // Fallback in-memory
  let count = 0;
  for (const [token, data] of memoryStore.entries()) {
    if (data.userId === safeUserId) {
      memoryStore.delete(token);
      count += 1;
    }
  }
  return count;
};
