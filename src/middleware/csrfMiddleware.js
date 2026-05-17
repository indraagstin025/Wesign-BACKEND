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
 * ## Persistence
 *
 * Saat ini pakai in-memory `Map`. Untuk deployment multi-instance:
 *   - Tetap berjalan: tiap instance simpan token-nya sendiri.
 *   - Trade-off: token yang di-issue di instance A tidak valid di instance B
 *     → user perlu refresh /auth/me (penalty UX kecil).
 *   - Untuk benar-benar shared, ganti `validTokens` Map dengan Redis adapter.
 *     TODO: implement bila trafik produksi membutuhkan.
 */

import crypto from "crypto";
import jwt from "jsonwebtoken";
import AuthError from "../errors/AuthError.js";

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
 * Store CSRF tokens yang valid (in-memory).
 *
 * Format value: { userId, issuedAt, expiresAt }
 *
 * userId disimpan untuk binding check pada `csrfValidation`.
 */
const validTokens = new Map();

const CSRF_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam

/**
 * Cleanup expired CSRF tokens setiap 10 menit.
 */
setInterval(
  () => {
    const now = Date.now();
    for (const [token, data] of validTokens.entries()) {
      if (data.expiresAt < now) {
        validTokens.delete(token);
      }
    }
  },
  10 * 60 * 1000,
);

/**
 * Generate dan store CSRF token bound ke userId.
 *
 * [M-2] Sebelumnya token tidak tahu siapa pemiliknya. Sekarang token
 *   "milik" satu user saja — saat validate, kita cek user yang authenticated
 *   sama dengan user saat issue.
 *
 * @param {string} userId - ID user yang request token (dari `req.user.id`).
 * @returns {string} CSRF token (hex string 64 chars).
 */
export const generateCsrfToken = (userId) => {
  if (!userId) {
    throw new Error("generateCsrfToken: userId wajib disediakan untuk binding.");
  }

  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = Date.now() + CSRF_TOKEN_TTL_MS;

  validTokens.set(token, {
    userId: String(userId),
    issuedAt: Date.now(),
    expiresAt,
  });

  return token;
};

/**
 * CSRF Token Validation Middleware
 * Skip untuk GET, HEAD, OPTIONS requests.
 * Validate untuk POST, PUT, DELETE, PATCH requests.
 */
export const csrfValidation = (req, res, next) => {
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
    throw AuthError.InvalidToken("CSRF token hilang. Header X-CSRF-Token diperlukan.");
  }

  const tokenData = validTokens.get(csrfToken);

  if (!tokenData) {
    throw AuthError.InvalidToken("CSRF token tidak valid atau kadaluarsa.");
  }

  if (tokenData.expiresAt < Date.now()) {
    validTokens.delete(csrfToken);
    throw AuthError.InvalidToken("CSRF token telah kadaluarsa. Silakan refresh halaman dan coba lagi.");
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
    throw AuthError.InvalidToken("CSRF token tidak terkait dengan user saat ini.");
  }

  next();
};

/**
 * Invalidate CSRF token setelah digunakan (optional, untuk extra security).
 * Bisa di-enable untuk one-time-use tokens.
 */
export const invalidateCsrfToken = (token) => {
  if (token) {
    validTokens.delete(token);
  }
};

/**
 * Invalidate semua token milik user tertentu.
 * Berguna saat logout / password reset / suspicious activity.
 *
 * @param {string} userId
 * @returns {number} Jumlah token yang di-invalidate.
 */
export const invalidateUserTokens = (userId) => {
  const safeUserId = String(userId);
  let count = 0;
  for (const [token, data] of validTokens.entries()) {
    if (data.userId === safeUserId) {
      validTokens.delete(token);
      count += 1;
    }
  }
  return count;
};
