/**
 * @file csrfMiddleware.js
 * @description CSRF protection middleware with Redis persistence and memory fallback.
 */

import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import AuthError from "../errors/AuthError.js";
import { set, getJSON, invalidate as cacheInvalidate, invalidatePattern, isReady } from "../lib/cache.js";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;
const CSRF_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const CSRF_TOKEN_TTL_MS = CSRF_TOKEN_TTL_SECONDS * 1000;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const PUBLIC_CSRF_PATHS = Object.freeze([
  "/api/auth/register",
  "/api/auth/login",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/refresh-token",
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

const decodeUserIdFromAuthHeader = (req) => {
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
  req.user?.id ? String(req.user.id) : decodeUserIdFromAuthHeader(req);

const collectCsrfTokenKeysFromRedisIndex = async (client, indexPattern) => {
  const tokensToDelete = [];

  for await (const key of client.scanIterator({ MATCH: indexPattern, COUNT: 100 })) {
    const keys = Array.isArray(key) ? key : [key];
    for (const k of keys) {
      const parts = k.split(":");
      const token = parts[parts.length - 1];
      tokensToDelete.push(cacheKey(token));
    }
  }

  return tokensToDelete;
};

const invalidateRedisUserTokens = async (safeUserId) => {
  const indexPattern = `csrf:user:${safeUserId}:*`;

  try {
    const { getClient } = await import("../lib/cache.js");
    const client = getClient();
    if (!client) return 0;

    const tokensToDelete = await collectCsrfTokenKeysFromRedisIndex(client, indexPattern);
    const idxDeleted = await invalidatePattern(indexPattern);
    if (tokensToDelete.length > 0) {
      await client.del(tokensToDelete);
    }

    return Math.max(idxDeleted, tokensToDelete.length);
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

  const token = crypto.randomBytes(32).toString("hex");
  const safeUserId = String(userId);
  const issuedAt = Date.now();

  if (isReady()) {
    await Promise.all([
      set(cacheKey(token), { userId: safeUserId, issuedAt }, CSRF_TOKEN_TTL_SECONDS),
      set(userIndexKey(safeUserId, token), "1", CSRF_TOKEN_TTL_SECONDS),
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
