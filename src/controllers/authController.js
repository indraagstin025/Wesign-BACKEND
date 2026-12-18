import crypto from "node:crypto";
import asyncHandler from "../utils/asyncHandler.js";
import { getFingerprint } from "../utils/requestUtils.js";
import { sendSuccess } from "../utils/responseHelper.js";
import AuthError from "../errors/AuthError.js";
import logger from "../utils/logger.js";
import { generateCsrfToken, invalidateUserTokens } from "../middleware/csrfMiddleware.js";
import {
  setSessionCookies,
  clearSessionCookies,
  getBaseCookieOptions,
  REFRESH_COOKIE_NAME,
  SESSION_ABSOLUTE_TTL_SECONDS,
  SESSION_IDLE_TTL_SECONDS,
} from "../utils/authCookieHelper.js";

/**
 * Controller untuk menangani endpoint autentikasi.
 * Menggunakan service layer untuk logika bisnis.
 */
export const createAuthController = (authService, auditService = null) => {
  const logAuthEvent = async (action, actorId, description, req) => {
    if (!auditService || !actorId) return;
    try {
      await auditService.log(action, actorId, actorId, description, req, {
        targetType: "USER",
      });
    } catch (error) {
      logger.warn(`[AUTH AUDIT] Gagal mencatat ${action}: ${error.message}`);
    }
  };

  return {
    /**
     * Endpoint untuk registrasi user baru.
     */
    register: asyncHandler(async (req, res) => {
      const { email, password, name, phoneNumber, address, isCompany } = req.body;
      const additionalData = { name, phoneNumber, address, isCompany: Boolean(isCompany) };

      const newUser = await authService.registerUser(email, password, additionalData);

      await logAuthEvent(
        "CREATE_USER",
        newUser.id,
        "Registrasi akun lokal berhasil.",
        req,
      );

      return sendSuccess(
        res,
        "Registrasi berhasil. Silakan cek email Anda untuk memverifikasi akun.",
        {
          email: newUser.email,
        },
        201,
      );
    }),

    /**
     * Endpoint untuk login user.
     */
    login: asyncHandler(async (req, res) => {
      const { email, password, rememberMe } = req.body;
      const fingerprint = getFingerprint(req);

      const { session, user } = await authService.loginUser(email, password, fingerprint, {
        rememberMe: Boolean(rememberMe),
      });

      setSessionCookies(res, session);

      await logAuthEvent("LOGIN", user.id, "Login berhasil.", req);

      // CSRF token dikirim di body (bukan cookie) dan disimpan di memori
      // frontend. Token ini terikat ke userId di server.
      const csrfToken = await generateCsrfToken(user.id);

      return sendSuccess(res, "Login berhasil", {
        user,
        csrfToken,
        expires_in: session.expires_in,
        session_expires_at: session.session_expires_at,
        idle_expires_at: session.idle_expires_at,
        server_time: session.server_time,
        remember_me: session.remember_me,
      });
    }),

    /**
     * Endpoint untuk menukarkan refresh token.
     * Mendukung pembacaan refresh token dari Cookie (Fase 3) atau Body (kompatibilitas Frontend).
     * Rotasi sesi dan set cookie baru di response.
     */
    refreshToken: asyncHandler(async (req, res) => {
      const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME] || req.body?.refresh_token;
      const fingerprint = getFingerprint(req);

      if (!refreshToken) {
        throw AuthError.InvalidToken("Refresh token tidak ditemukan.");
      }

      const { session, user } = await authService.refreshToken(refreshToken, fingerprint);

      setSessionCookies(res, session);

      const csrfToken = await generateCsrfToken(user.id);

      return sendSuccess(res, "Token berhasil diperbarui", {
        user,
        csrfToken,
        expires_in: session.expires_in,
        session_expires_at: session.session_expires_at,
        idle_expires_at: session.idle_expires_at,
        server_time: session.server_time,
        remember_me: session.remember_me,
      });
    }),

    /**
     * Endpoint untuk logout user.
     * Mencabut sesi dan membersihkan kedua cookie wesign_access dan wesign_refresh.
     * Refresh token dibaca dari Cookie atau Body (kompatibilitas Frontend).
     */
    logout: asyncHandler(async (req, res) => {
      const userId = req.user?.id || null;
      const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME] || req.body?.refresh_token;

      try {
        if (!userId && !refreshToken) {
          throw AuthError.MissingToken("User tidak terautentikasi.");
        }
        const result = await authService.logoutUser(userId, refreshToken);
        if (result?.userId) {
          await invalidateUserTokens(result.userId).catch(() => {});
          await logAuthEvent("LOGOUT", result.userId, "Logout berhasil.", req);
        }
      } finally {
        // Selalu hapus cookie, termasuk ketika access token sudah kedaluwarsa
        // atau revoke ke database gagal. Jangan biarkan browser menyimpan
        // cookie sesi yang sudah tidak valid.
        clearSessionCookies(res);
      }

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
      await logAuthEvent(
        "RESET_PASSWORD",
        result.userId,
        "Kata sandi berhasil direset dan seluruh sesi dicabut.",
        req,
      );
      return sendSuccess(res, result.message);
    }),

    /**
     * Endpoint untuk verifikasi email.
     */
    verifyEmail: asyncHandler(async (req, res) => {
      const { token } = req.body;
      const result = await authService.verifyEmail(token);
      await logAuthEvent(
        "VERIFY_EMAIL",
        result.userId,
        "Email berhasil diverifikasi.",
        req,
      );
      return sendSuccess(res, result.message);
    }),

    /**
     * Endpoint untuk mengirim ulang email verifikasi.
     */
    resendVerification: asyncHandler(async (req, res) => {
      const { email } = req.body;
      const result = await authService.resendVerificationEmail(email);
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
      const sessionStartedAt = req.auth?.sessionStartedAt;
      const idleIssuedAt = req.auth?.tokenIssuedAt || sessionStartedAt;
      return sendSuccess(res, "Data user berhasil diambil", {
        user: req.user,
        csrfToken: csrfToken,
        session_expires_at: sessionStartedAt
          ? (sessionStartedAt + SESSION_ABSOLUTE_TTL_SECONDS) * 1000
          : null,
        idle_expires_at: idleIssuedAt
          ? (idleIssuedAt + SESSION_IDLE_TTL_SECONDS) * 1000
          : null,
        server_time: Date.now(),
        remember_me: req.auth?.rememberMe === true,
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
        ...getBaseCookieOptions(),
        maxAge: 5 * 60 * 1000, // 5 menit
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
      res.clearCookie("oauth_state", getBaseCookieOptions());

      // 1. Tangani jika pengguna membatalkan izin / Google mengembalikan error
      if (googleError) {
        logger.warn(`[OAuth] Google OAuth callback error: ${googleError}`);
        res.set("Cache-Control", "no-store");
        res.set("Referrer-Policy", "no-referrer");
        return res.redirect(`${frontendUrl}/login?error=access_denied`);
      }

      // 2. Proteksi Anti-CSRF: Validasi kecocokan state
      if (!state || !storedState || state !== storedState) {
        logger.warn("[OAuth] State mismatch atau cookie hilang. Kemungkinan serangan CSRF.");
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
        logger.error(`[OAuth] Gagal memproses callback Google: ${err.message}`);
        const errorCode = err.code || "oauth_failed";
        res.set("Cache-Control", "no-store");
        res.set("Referrer-Policy", "no-referrer");
        return res.redirect(`${frontendUrl}/login?error=${encodeURIComponent(errorCode)}`);
      }
    }),
  };
};
