/**
 * @file csrfMiddleware.js
 * @description CSRF protection middleware with Redis persistence and memory fallback.
 */

import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import AuthError from "../errors/AuthError.js";
import { ACCESS_COOKIE_NAME } from "../utils/authCookieHelper.js";
import { set, getJSON, invalidate as cacheInvalidate, isReady } from "../lib/cache.js";
import { jwtVerifyOptions } from "../config/authJwt.js";
import { isAllowedOrigin } from "../config/corsOrigins.js";
import logger from "../utils/logger.js";

const CSRF_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const CSRF_TOKEN_TTL_MS = CSRF_TOKEN_TTL_SECONDS * 1000;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const PUBLIC_CSRF_PATHS = Object.freeze([
  "/api/auth/register",
  "/api/auth/login",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/resend-verification",
  "/api/auth/refresh-token",
  "/api/auth/verify-email",
  "/api/signatures/verify-file",
]);

const PUBLIC_CSRF_PATTERNS = Object.freeze([
  /^\/api\/signatures\/verify\/[^/]+\/unlock$/,
]);

const memoryStore = new Map();

const csrfCleanupInterval = setInterval(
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
csrfCleanupInterval.unref?.();

const cacheKey = (token) => `csrf:${token}`;
const userIndexKey = (userId, token) => `csrf:user:${userId}:${token}`;
const currentUserTokenKey = (userId) => `csrf:current:${userId}`;
const MIN_REFRESH_INTERVAL_MS = 60 * 1000;

const shouldSkipCsrfValidation = (req) =>
  SAFE_METHODS.has(req.method) ||
  PUBLIC_CSRF_PATHS.includes(req.path) ||
  PUBLIC_CSRF_PATTERNS.some((pattern) => pattern.test(req.path));

const getMemoryCsrfTokenData = (csrfToken) => {
  const cached = memoryStore.get(csrfToken);
  if (!cached) return null;

  if (cached.expiresAt < Date.now()) {
    memoryStore.delete(csrfToken);
    return null;
  }

  return { userId: cached.userId, issuedAt: cached.issuedAt };
};

const getStoredCsrfTokenData = async (csrfToken) =>
  isReady() ? getJSON(cacheKey(csrfToken)) : getMemoryCsrfTokenData(csrfToken);

/**
 * Resolve userId directly dari access token.
 *
 * csrfValidation dipasang global SEBELUM authMiddleware, sehingga req.user
 * belum tersedia saat validasi. Tanpa langkah ini, pengecekan "token milik
 * user yang sama" tidak pernah berjalan dan CSRF token milik akun penyerang
 * bisa dipakai untuk request atas nama korban.
 *
 * Bila access token tidak ada/kedaluwarsa, kembalikan null. Request tersebut
 * tetap akan ditolak authMiddleware, jadi tidak ada aksi yang dieksekusi.
 */
const getAuthenticatedUserId = (req) => {
  if (req.user?.id) return String(req.user.id);

  let token = req.cookies?.[ACCESS_COOKIE_NAME];
  if (!token && req.headers.authorization?.startsWith("Bearer ")) {
    token = req.headers.authorization.slice(7);
  }
  if (!token) return null;

  const secret = process.env.ACCESS_TOKEN_SECRET;
  if (!secret) return null;

  try {
    const decoded = jwt.verify(token, secret, jwtVerifyOptions);
    return decoded.userId ? String(decoded.userId) : null;
  } catch {
    return null;
  }
};

const invalidateRedisUserTokens = async (safeUserId) => {
  try {
    const { getClient } = await import("../lib/cache.js");
    const client = getClient();
    if (!client) return 0;

    // [PERF] No SCAN — lookup current token via pointer key, then DEL
    // known keys directly. SCAN is O(N) over ALL Redis keys which is
    // very slow when Redis has thousands of entries (especially from
    // cross-region). Direct DEL is O(1) per key.
    const currentRaw = await client.get(currentUserTokenKey(safeUserId));
    const keysToDelete = [currentUserTokenKey(safeUserId)];

    if (currentRaw) {
      try {
        const current = JSON.parse(currentRaw);
        if (current?.token) {
          keysToDelete.push(cacheKey(current.token));
          keysToDelete.push(userIndexKey(safeUserId, current.token));
        }
      } catch {
        keysToDelete.push(cacheKey(currentRaw));
      }
    }

    const deleted = await client.del(keysToDelete);
    return deleted;
  } catch (err) {
    logger.warn(`[csrf] invalidateUserTokens fail: ${err.message}`);
    return 0;
  }
};

const invalidateMemoryUserTokens = (safeUserId) => {
  let count = 0;

  for (const [token, data] of memoryStore.entries()) {
    if (data.userId === safeUserId) {
      memoryStore.delete(token);
      count += 1;
    }
  }

  return count;
};

const getLatestMemoryUserToken = (safeUserId) => {
  let latest = null;

  for (const [token, data] of memoryStore.entries()) {
    if (data.userId !== safeUserId || data.expiresAt <= Date.now()) continue;
    if (!latest || data.issuedAt > latest.issuedAt) {
      latest = { token, issuedAt: data.issuedAt };
    }
  }

  return latest;
};

export const generateCsrfToken = async (userId) => {
  if (!userId) {
    throw new Error("generateCsrfToken: userId wajib disediakan untuk binding.");
  }

  const safeUserId = String(userId);
  const current = isReady()
    ? await getJSON(currentUserTokenKey(safeUserId))
    : getLatestMemoryUserToken(safeUserId);

  // Token dipakai ulang hanya dalam window singkat. Setelahnya token
  // dirotasi dan token lama dihapus, sehingga token yang bocor tidak
  // berlaku sampai TTL 24 jam.
  if (current?.token && Date.now() - current.issuedAt < MIN_REFRESH_INTERVAL_MS) {
    return current.token;
  }

  if (current?.token) {
    if (isReady()) {
      await invalidateRedisUserTokens(safeUserId);
    } else {
      invalidateMemoryUserTokens(safeUserId);
    }
  }

  const token = crypto.randomBytes(32).toString("hex");
  const issuedAt = Date.now();

  if (isReady()) {
    try {
      await Promise.all([
        set(cacheKey(token), { userId: safeUserId, issuedAt }, CSRF_TOKEN_TTL_SECONDS),
        set(userIndexKey(safeUserId, token), "1", CSRF_TOKEN_TTL_SECONDS),
        set(currentUserTokenKey(safeUserId), { token, userId: safeUserId, issuedAt }, CSRF_TOKEN_TTL_SECONDS),
      ]);
      return token;
    } catch (err) {
      logger.warn(`[csrf] Redis write gagal, memakai memory fallback: ${err.message}`);
    }
  }

  memoryStore.set(token, {
    userId: safeUserId,
    issuedAt,
    expiresAt: issuedAt + CSRF_TOKEN_TTL_MS,
  });

  return token;
};

/**
 * Endpoint auth yang tidak memakai CSRF token tetap harus menolak origin
 * asing. Browser mengirim Origin pada POST; klien non-browser (tanpa
 * Origin) diizinkan melewati pemeriksaan ini.
 */
export const requireTrustedOrigin = (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();

  const origin = req.headers.origin;
  if (!origin || isAllowedOrigin(origin)) return next();

  return next(AuthError.InvalidToken("Origin request tidak diizinkan."));
};

export const csrfValidation = async (req, res, next) => {
  if (shouldSkipCsrfValidation(req)) {
    return next();
  }

  const csrfToken = req.headers["x-csrf-token"];
  if (!csrfToken) {
    return next(AuthError.InvalidToken("CSRF token hilang. Header X-CSRF-Token diperlukan."));
  }

  try {
    const tokenData = await getStoredCsrfTokenData(csrfToken);
    if (!tokenData) {
      return next(AuthError.InvalidToken("CSRF token tidak valid atau kadaluarsa."));
    }

    const authenticatedUserId = getAuthenticatedUserId(req);
    if (authenticatedUserId && authenticatedUserId !== tokenData.userId) {
      return next(AuthError.InvalidToken("CSRF token tidak terkait dengan user saat ini."));
    }
  } catch (err) {
    logger.warn(`[csrf] Lookup error: ${err.message}`);
    return next(AuthError.InvalidToken("Sistem CSRF tidak tersedia, coba lagi sebentar."));
  }

  next();
};

export const invalidateCsrfToken = async (token) => {
  if (!token) return;

  if (isReady()) {
    await cacheInvalidate(cacheKey(token));
  } else {
    memoryStore.delete(token);
  }
};

export const invalidateUserTokens = async (userId) => {
  const safeUserId = String(userId);
  return isReady()
    ? invalidateRedisUserTokens(safeUserId)
    : invalidateMemoryUserTokens(safeUserId);
};
