/**
 * @file authCookieHelper.js
 * @description Helper terpusat untuk konfigurasi, pemasangan, dan pembersihan
 * cookie sesi HttpOnly (wesign_access & wesign_refresh).
 */

export const ACCESS_COOKIE_NAME = "wesign_access";
export const REFRESH_COOKIE_NAME = "wesign_refresh";

/**
 * Mendapatkan opsi dasar cookie sesi.
 * Menggunakan host-only cookie (tanpa atribut domain eksplisit) agar kompatibel
 * baik pada development (localhost) maupun deployment production.
 *
 * @returns {import("express").CookieOptions}
 */
export const getBaseCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
});

/**
 * Memasang cookie sesi access token (15m) dan refresh token (7d) ke HTTP response.
 *
 * @param {import("express").Response} res
 * @param {{ access_token?: string, refresh_token?: string }} session
 */
export const setSessionCookies = (res, session) => {
  if (!res || !session) return;
  const baseOptions = getBaseCookieOptions();

  if (session.access_token) {
    res.cookie(ACCESS_COOKIE_NAME, session.access_token, {
      ...baseOptions,
      maxAge: 15 * 60 * 1000, // 15 menit
    });
  }

  if (session.refresh_token) {
    res.cookie(REFRESH_COOKIE_NAME, session.refresh_token, {
      ...baseOptions,
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 hari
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
