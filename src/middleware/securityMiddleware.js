/**
 * @file securityMiddleware.js
 * @description Middleware untuk meningkatkan keamanan aplikasi melalui Header HTTP.
 * Termasuk Content Security Policy (CSP), Fingerprinting, dan perlindungan XSS/Clickjacking.
 */

export const securityMiddleware = (req, res, next) => {
  // 1. Content Security Policy (CSP)
  // Membatasi sumber skrip, gaya, dan gambar untuk mencegah XSS.
  // Karena ini adalah API, CSP lebih fokus pada pelarangan eksekusi skrip inline yang tidak sah
  // jika ada halaman HTML statis atau Swagger UI.
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; " +
    "script-src 'self' 'unsafe-inline' https://unpkg.com https://cdnjs.cloudflare.com; " + // Izinkan unpkg/cdnjs untuk PDF Worker
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; " +
    "img-src 'self' data: https://*.supabase.co; " + // Izinkan Supabase Storage
    "connect-src 'self' https://*.supabase.co http://localhost:3000; " +
    "frame-ancestors 'none'; " + // Mencegah Clickjacking
    "object-src 'none';"
  );

  // 2. Keamanan Header Lainnya
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  
  // 3. Strict-Transport-Security (HSTS) - Hanya jika menggunakan HTTPS
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  next();
};

/**
 * Middleware untuk mengidentifikasi sidik jari perangkat secara sederhana.
 * Berguna untuk pengecekan konsistensi sesi.
 */
export const requestFingerprint = (req, res, next) => {
  req.fingerprint = {
    ip: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
    userAgent: req.headers['user-agent']
  };
  next();
};
