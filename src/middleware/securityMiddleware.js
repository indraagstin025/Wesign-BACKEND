/**
 * @file securityMiddleware.js
 * @description Middleware untuk meningkatkan keamanan aplikasi melalui Header HTTP.
 * Termasuk Content Security Policy (CSP), Fingerprinting, dan perlindungan XSS/Clickjacking.
 */

import crypto from "crypto";

export const securityMiddleware = (req, res, next) => {
  // Generate nonce untuk inline scripts
  // ✅ Menggunakan crypto.randomBytes untuk nonce yang cryptographically secure
  const nonce = crypto.randomBytes(16).toString("base64");
  res.locals.nonce = nonce;

  // 1. Content Security Policy (CSP)
  // Menggunakan nonce untuk mencegah XSS attacks
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; ` +
      `script-src 'self' 'nonce-${nonce}' https://unpkg.com https://cdnjs.cloudflare.com; ` +
      `style-src 'self' 'nonce-${nonce}' https://fonts.googleapis.com; ` +
      `font-src 'self' https://fonts.gstatic.com; ` +
      `img-src 'self' data: https://*.supabase.co; ` +
      `connect-src 'self' https://*.supabase.co http://localhost:3000; ` +
      `frame-ancestors 'none'; ` +
      `object-src 'none'; ` +
      `base-uri 'self'; ` +
      `form-action 'self';`,
  );

  // 2. Keamanan Header Lainnya
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-XSS-Protection", "1; mode=block");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

  // 3. Strict-Transport-Security (HSTS) - Hanya jika menggunakan HTTPS
  if (req.secure || req.headers["x-forwarded-proto"] === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  next();
};

/**
 * Middleware untuk mengidentifikasi sidik jari perangkat.
 * Berguna untuk pengecekan konsistensi sesi.
 * 
 * CATATAN: CSRF token TIDAK di-generate di sini.
 * CSRF token hanya di-generate oleh endpoint /auth/me (via authController.me)
 * agar tidak membanjiri memory dengan token yang tidak terpakai.
 */
export const requestFingerprint = (req, res, next) => {
  req.fingerprint = {
    ip: req.ip || req.headers["x-forwarded-for"] || req.socket.remoteAddress,
    userAgent: req.headers["user-agent"],
  };

  next();
};
