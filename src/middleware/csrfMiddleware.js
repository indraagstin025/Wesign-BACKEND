/**
 * @file csrfMiddleware.js
 * @description Middleware untuk CSRF (Cross-Site Request Forgery) protection.
 * Validates CSRF token di setiap POST/PUT/DELETE/PATCH request.
 *
 * Flow:
 * 1. Frontend ambil CSRF token dari /auth/me endpoint
 * 2. Frontend kirim token di header X-CSRF-Token pada setiap modifying request
 * 3. Middleware ini validate token sebelum request diproses
 */

import crypto from "crypto";
import AuthError from "../errors/AuthError.js";

/**
 * Store CSRF tokens yang valid (in-memory).
 * Di production, gunakan Redis untuk distributed systems.
 * Format: { token: { csrfToken, issuedAt, expiresAt } }
 */
const validTokens = new Map();

/**
 * Cleanup expired CSRF tokens setiap 10 menit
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
 * Generate dan store CSRF token untuk frontend
 * Dipanggil di /auth/me endpoint
 * @returns {string} CSRF token
 */
export const generateCsrfToken = () => {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = Date.now() + 24 * 60 * 60 * 1000; // 24 jam

  validTokens.set(token, {
    issuedAt: Date.now(),
    expiresAt,
  });

  return token;
};

/**
 * CSRF Token Validation Middleware
 * Skip untuk GET, HEAD, OPTIONS requests
 * Validate untuk POST, PUT, DELETE, PATCH requests
 */
export const csrfValidation = (req, res, next) => {
  // Skip CSRF check untuk GET, HEAD, OPTIONS (safe methods)
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return next();
  }

  // Skip CSRF check untuk public endpoints (tanpa autentikasi)
  // Note: request path includes /api prefix (e.g., /api/auth/login)
  // IMPORTANT: /auth/refresh-token harus di-skip karena digunakan saat token refresh (catch-22 untuk CSRF)
  const publicPaths = [
    "/api/auth/register",
    "/api/auth/login",
    "/api/auth/forgot-password",
    "/api/auth/reset-password",
    "/api/auth/refresh-token", // Skip CSRF untuk token refresh
  ];
  if (publicPaths.some((path) => req.path.startsWith(path))) {
    return next();
  }

  // Ambil CSRF token dari request header
  const csrfToken = req.headers["x-csrf-token"];

  if (!csrfToken) {
    throw AuthError.InvalidToken("CSRF token hilang. Header X-CSRF-Token diperlukan.");
  }

  // Validasi token
  const tokenData = validTokens.get(csrfToken);

  if (!tokenData) {
    throw AuthError.InvalidToken("CSRF token tidak valid atau kadaluarsa.");
  }

  if (tokenData.expiresAt < Date.now()) {
    validTokens.delete(csrfToken);
    throw AuthError.InvalidToken("CSRF token telah kadaluarsa. Silakan refresh halaman dan coba lagi.");
  }

  // Token valid - lanjutkan
  next();
};

/**
 * Invalidate CSRF token setelah digunakan (optional, untuk extra security)
 * Bisa di-enable untuk one-time-use tokens
 */
export const invalidateCsrfToken = (token) => {
  if (token) {
    validTokens.delete(token);
  }
};
