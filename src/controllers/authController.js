import crypto from "node:crypto";
import asyncHandler from "../utils/asyncHandler.js";
import { getFingerprint } from "../utils/requestUtils.js";
import { sendSuccess } from "../utils/responseHelper.js";
import AuthError from "../errors/AuthError.js";
import { generateCsrfToken } from "../middleware/csrfMiddleware.js";
import {
  setSessionCookies,
  clearSessionCookies,
  REFRESH_COOKIE_NAME,
} from "../utils/authCookieHelper.js";

/**
 * Controller untuk menangani endpoint autentikasi.
 * Menggunakan service layer untuk logika bisnis.
 */
export const createAuthController = (authService) => {
  return {
    /**
     * Endpoint untuk registrasi user baru.
     */
    register: asyncHandler(async (req, res) => {
      const { email, password, name, phoneNumber, address } = req.body;
      const additionalData = { name, phoneNumber, address };

      const newUser = await authService.registerUser(email, password, additionalData);

      return sendSuccess(
        res,
        "Registrasi berhasil. Silakan cek email Anda untuk memverifikasi akun.",
        {
          id: newUser.id,
          name: newUser.name,
          email: newUser.email,
        },
        201,
      );
    }),

    /**
     * Endpoint untuk login user.
     */
    login: asyncHandler(async (req, res) => {
      const { email, password } = req.body;
      const fingerprint = getFingerprint(req);

      const { session, user } = await authService.loginUser(email, password, fingerprint);

      setSessionCookies(res, session);

      return sendSuccess(res, "Login berhasil", {
        user,
        expires_in: session.expires_in,
      });
    }),

    /**
     * Endpoint untuk menukarkan refresh token.
     * Mengambil refresh token HANYA dari cookie wesign_refresh (cookie-only, Fase 3).
     * Rotasi sesi dan set cookie baru di response.
     */
    refreshToken: asyncHandler(async (req, res) => {
      const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
      const fingerprint = getFingerprint(req);

      if (!refreshToken) {
        throw AuthError.InvalidToken("Refresh token tidak ditemukan.");
      }

      const { session, user } = await authService.refreshToken(refreshToken, fingerprint);

      setSessionCookies(res, session);

      return sendSuccess(res, "Token berhasil diperbarui", {
        user,
        expires_in: session.expires_in,
      });
    }),

    /**
     * Endpoint untuk logout user.
     * Mencabut sesi dan membersihkan kedua cookie wesign_access dan wesign_refresh.
     * Refresh token dibaca HANYA dari cookie wesign_refresh (cookie-only, Fase 3).
     */
    logout: asyncHandler(async (req, res) => {
      const userId = req.user?.id; // Selalu gunakan user ID dari token yang sudah diverifikasi
      const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];

      if (!userId) {
        throw AuthError.MissingToken("User tidak terautentikasi.");
      }

      await authService.logoutUser(userId, refreshToken);
      clearSessionCookies(res);

      return sendSuccess(res, "Anda telah berhasil Logout.");
    }),

    /**
     * Endpoint untuk permintaan reset password.
     */
    forgotPassword: asyncHandler(async (req, res) => {
      const { email } = req.body;
      const result = await authService.forgotPassword(email);
      return sendSuccess(res, result.message);
    }),

    /**
     * Endpoint untuk mengeksekusi reset password.
     */
    resetPassword: asyncHandler(async (req, res) => {
      const { token, newPassword } = req.body;
      const result = await authService.resetPassword(token, newPassword);
      return sendSuccess(res, result.message);
    }),

    /**
     * Endpoint untuk verifikasi email.
     */
    verifyEmail: asyncHandler(async (req, res) => {
      const { token } = req.body;
      const result = await authService.verifyEmail(token);
      return sendSuccess(res, result.message);
    }),

    /**
     * Endpoint untuk mendapatkan profile user yang sedang login (Session).
     * Juga generate dan return CSRF token untuk digunakan di POST/PUT/DELETE requests.
     * CSRF token HANYA di-generate di endpoint ini (bukan setiap request) untuk efisiensi.
     */
    me: asyncHandler(async (req, res) => {
      // [M-2] CSRF token bound ke userId — token user A tidak bisa dipakai user B.
      // [BE-13] generateCsrfToken sekarang async (Redis-backed).
      const csrfToken = await generateCsrfToken(req.user.id);
      return sendSuccess(res, "Data user berhasil diambil", {
        user: req.user,
        csrfToken: csrfToken,
      });
    }),

    /**
     * Endpoint untuk inisiasi otorisasi Google OAuth 2.0 (SSO).
     * Membentuk token state acak anti-CSRF, menyimpannya di cookie HttpOnly,
     * dan mengarahkan browser pengguna ke halaman otorisasi Google.
     */
    googleAuth: asyncHandler(async (req, res) => {
      const state = crypto.randomBytes(32).toString("hex");

      res.cookie("oauth_state", state, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: 5 * 60 * 1000, // 5 menit
        path: "/",
      });

      const authUrl = authService.getGoogleAuthUrl(state);
      return res.redirect(authUrl);
    }),

    /**
     * Endpoint callback Google OAuth 2.0.
     * Memvalidasi parameter state anti-CSRF dari cookie, menukarkan authorization code,
     * dan mengarahkan user ke Frontend dengan token sesi.
     */
    googleCallback: asyncHandler(async (req, res) => {
      const { code, state, error: googleError } = req.query;
      const storedState =
        req.cookies?.oauth_state ||
        (req.headers.cookie && req.headers.cookie.match(/oauth_state=([^;]+)/)?.[1]);
      const frontendUrl = (
        process.env.FRONTEND_URL ||
        process.env.CLIENT_URL ||
        "http://localhost:5173"
      ).replace(/\/$/, "");

      // Selalu bersihkan cookie oauth_state setelah digunakan
      res.clearCookie("oauth_state", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
      });

      // 1. Tangani jika pengguna membatalkan izin / Google mengembalikan error
      if (googleError) {
        console.warn("[OAuth] Google OAuth callback error:", googleError);
        res.set("Cache-Control", "no-store");
        res.set("Referrer-Policy", "no-referrer");
        return res.redirect(`${frontendUrl}/login?error=access_denied`);
      }

      // 2. Proteksi Anti-CSRF: Validasi kecocokan state
      if (!state || !storedState || state !== storedState) {
        console.warn("[OAuth] State mismatch atau cookie hilang. Kemungkinan serangan CSRF.");
        res.set("Cache-Control", "no-store");
        res.set("Referrer-Policy", "no-referrer");
        return res.redirect(`${frontendUrl}/login?error=csrf_detected`);
      }

      // 3. Validasi keberadaan authorization code
      if (!code || typeof code !== "string" || code.trim() === "") {
        res.set("Cache-Control", "no-store");
        res.set("Referrer-Policy", "no-referrer");
        return res.redirect(`${frontendUrl}/login?error=missing_code`);
      }

      // 4. Eksekusi use case Google Callback
      const fingerprint = getFingerprint(req);
      try {
        const { session } = await authService.handleGoogleCallback(code.trim(), fingerprint);
        setSessionCookies(res, session);
        res.set("Cache-Control", "no-store");
        res.set("Referrer-Policy", "no-referrer");
        return res.redirect(`${frontendUrl}/dashboard`);
      } catch (err) {
        console.error("[OAuth] Gagal memproses callback Google:", err.message);
        const errorCode = err.code || "oauth_failed";
        res.set("Cache-Control", "no-store");
        res.set("Referrer-Policy", "no-referrer");
        return res.redirect(`${frontendUrl}/login?error=${encodeURIComponent(errorCode)}`);
      }
    }),
  };
};
