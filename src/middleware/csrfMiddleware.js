/**
 * @file csrfMiddleware.js
 * @description CSRF protection middleware with Redis persistence and memory fallback.
 */

import crypto from "node:crypto";
import AuthError from "../errors/AuthError.js";
import { set, getJSON, invalidate as cacheInvalidate, isReady } from "../lib/cache.js";

const CSRF_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const CSRF_TOKEN_TTL_MS = CSRF_TOKEN_TTL_SECONDS * 1000;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const PUBLIC_CSRF_PATHS = Object.freeze([
  "/api/auth/register",
  "/api/auth/login",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/refresh-token",
  "/api/auth/verify-email",
  "/api/auth/google",
]);

const memoryStore = new Map();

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
const currentUserTokenKey = (userId) => `csrf:current:${userId}`;
const MIN_REFRESH_INTERVAL_MS = 60 * 1000;

const shouldSkipCsrfValidation = (req) =>
  SAFE_METHODS.has(req.method) ||
  PUBLIC_CSRF_PATHS.some((path) => req.path.startsWith(path));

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

const getAuthenticatedUserId = (req) =>
  req.user?.id ? String(req.user.id) : null;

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
    console.warn("[csrf] invalidateUserTokens fail:", err.message);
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

export const generateCsrfToken = async (userId) => {
  if (!userId) {
    throw new Error("generateCsrfToken: userId wajib disediakan untuk binding.");
  }

  const safeUserId = String(userId);

  // [PERF] Single Redis GET — payload { token, userId, issuedAt } disimpan
  // langsung di csrf:current:{userId}. Sebelumnya 2 sequential GET (pointer
  // key → token key).
  if (isReady()) {
    const current = await getJSON(currentUserTokenKey(safeUserId));
    if (current?.token && (Date.now() - current.issuedAt) > MIN_REFRESH_INTERVAL_MS) {
      return current.token;
    }
  } else {
    for (const [token, data] of memoryStore.entries()) {
      if (data.userId === safeUserId && data.expiresAt > Date.now() && (Date.now() - data.issuedAt) > MIN_REFRESH_INTERVAL_MS) {
        return token;
      }
    }
  }

  const token = crypto.randomBytes(32).toString("hex");
  const issuedAt = Date.now();

  if (isReady()) {
    await Promise.all([
      set(cacheKey(token), { userId: safeUserId, issuedAt }, CSRF_TOKEN_TTL_SECONDS),
      set(userIndexKey(safeUserId, token), "1", CSRF_TOKEN_TTL_SECONDS),
      set(currentUserTokenKey(safeUserId), { token, userId: safeUserId, issuedAt }, CSRF_TOKEN_TTL_SECONDS),
    ]);
  } else {
    memoryStore.set(token, {
      userId: safeUserId,
      issuedAt,
      expiresAt: issuedAt + CSRF_TOKEN_TTL_MS,
    });
  }

  return token;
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
    console.warn("[csrf] Lookup error:", err.message);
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
