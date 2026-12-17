/**
 * @file authCookieHelper.js
 * @description Helper terpusat untuk konfigurasi, pemasangan, dan pembersihan
 * cookie sesi HttpOnly (wesign_access & wesign_refresh).
 */

export const ACCESS_COOKIE_NAME = "wesign_access";
export const REFRESH_COOKIE_NAME = "wesign_refresh";
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const SESSION_ABSOLUTE_TTL_SECONDS = 10 * 60 * 60;
export const SESSION_IDLE_TTL_SECONDS = 60 * 60;

/**
 * SameSite default:
 * - production: "none" + Secure, karena frontend (Vercel) dan backend (Railway)
 *   berada pada registrable domain berbeda.
 * - development: "lax", cukup untuk localhost:5173 -> localhost:3000.
 * Dapat dioverride lewat COOKIE_SAME_SITE.
 */
const getSameSite = () => {
  const configured = String(process.env.COOKIE_SAME_SITE || "").toLowerCase();
  if (["lax", "strict", "none"].includes(configured)) return configured;
  return process.env.NODE_ENV === "production" ? "none" : "lax";
};

if (process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE === "false") {
  throw new Error("COOKIE_SECURE=false tidak diizinkan di production environment.");
}

const getSecureCookie = (sameSite) => {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  return process.env.NODE_ENV === "production" || sameSite === "none";
};

/**
 * Mendapatkan opsi dasar cookie sesi.
 * Menggunakan host-only cookie (tanpa atribut domain eksplisit) agar kompatibel
 * baik pada development (localhost) maupun deployment production.
 *
 * @returns {import("express").CookieOptions}
 */
export const getBaseCookieOptions = () => {
  const sameSite = getSameSite();
  return {
    httpOnly: true,
    secure: getSecureCookie(sameSite),
    sameSite,
    path: "/",
  };
};

/**
 * Memasang cookie sesi access token (15m) dan refresh token
 * (session cookie, atau persisten maksimal 10 jam bila rememberMe).
 *
 * @param {import("express").Response} res
 * @param {{ access_token?: string, refresh_token?: string, remember_me?: boolean }} session
 */
export const setSessionCookies = (res, session) => {
  if (!res || !session) return;
  const baseOptions = getBaseCookieOptions();

  if (session.access_token) {
    res.cookie(ACCESS_COOKIE_NAME, session.access_token, {
      ...baseOptions,
      maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
    });
  }

  if (session.refresh_token) {
    res.cookie(REFRESH_COOKIE_NAME, session.refresh_token, {
      ...baseOptions,
      // "Ingat perangkat ini" memperpanjang cookie sampai batas absolut sesi.
      // Tanpa rememberMe, cookie menjadi session cookie (hilang saat browser ditutup).
      ...(session.remember_me ? { maxAge: SESSION_ABSOLUTE_TTL_SECONDS * 1000 } : {}),
    });
  }
};

/**
 * Membersihkan kedua cookie sesi dari browser client dengan opsi identik.
 *
 * @param {import("express").Response} res
 */
export const clearSessionCookies = (res) => {
  if (!res) return;
  const baseOptions = getBaseCookieOptions();
  res.clearCookie(ACCESS_COOKIE_NAME, baseOptions);
  res.clearCookie(REFRESH_COOKIE_NAME, baseOptions);
};
