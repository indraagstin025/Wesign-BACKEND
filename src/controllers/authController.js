import crypto from "node:crypto";
import asyncHandler from "../utils/asyncHandler.js";
import { getFingerprint } from "../utils/requestUtils.js";
import { sendSuccess } from "../utils/responseHelper.js";
import AuthError from "../errors/AuthError.js";
import { generateCsrfToken } from "../middleware/csrfMiddleware.js";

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

      return sendSuccess(res, "Login berhasil", {
        user,
        token: session.access_token,
        refresh_token: session.refresh_token,
        expires_in: session.expires_in,
      });
    }),

    /**
     * Endpoint untuk menukarkan refresh token.
     * Tidak memerlukan access token karena tujuannya adalah mendapatkan access token baru
     * ketika yang lama sudah expired. Validasi dilakukan via refresh token itu sendiri.
     */
    refreshToken: asyncHandler(async (req, res) => {
      const { refresh_token } = req.body;
      const fingerprint = getFingerprint(req);

      if (!refresh_token) {
        throw AuthError.InvalidToken("Refresh token tidak ditemukan dalam request body.");
      }

      const { session, user } = await authService.refreshToken(refresh_token, fingerprint);

      return sendSuccess(res, "Token berhasil diperbarui", {
        token: session.access_token,
        refresh_token: session.refresh_token,
        user,
      });
    }),

    /**
     * Endpoint untuk logout user.
     */
    logout: asyncHandler(async (req, res) => {
      const userId = req.user?.id; // Selalu gunakan user ID dari token yang sudah diverifikasi
      const refreshToken = req.body.refresh_token;

      if (!userId) {
        throw AuthError.MissingToken("User tidak terautentikasi.");
      }

      await authService.logoutUser(userId, refreshToken);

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
      console.log("[VERIFY-EMAIL] Received token:", token);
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
        return res.redirect(
          `${frontendUrl}/login?error=access_denied&details=${encodeURIComponent(String(googleError))}`
        );
      }

      // 2. Proteksi Anti-CSRF: Validasi kecocokan state
      if (!state || !storedState || state !== storedState) {
        console.warn("[OAuth] State mismatch atau cookie hilang. Kemungkinan serangan CSRF.", {
          receivedState: state,
          storedState,
        });
        return res.redirect(`${frontendUrl}/login?error=csrf_detected`);
      }

      // 3. Validasi keberadaan authorization code
      if (!code || typeof code !== "string" || code.trim() === "") {
        return res.redirect(`${frontendUrl}/login?error=missing_code`);
      }

      // 4. Eksekusi use case Google Callback
      const fingerprint = getFingerprint(req);
      try {
        const { session } = await authService.handleGoogleCallback(code.trim(), fingerprint);
        const redirectUrl = new URL(`${frontendUrl}/auth/callback`);
        redirectUrl.searchParams.set("token", session.access_token);
        redirectUrl.searchParams.set("refresh_token", session.refresh_token);
        if (session.expires_in) {
          redirectUrl.searchParams.set("expires_in", String(session.expires_in));
        }
        return res.redirect(redirectUrl.toString());
      } catch (err) {
        console.error("[OAuth] Gagal memproses callback Google:", err.message);
        const errorCode = err.code || "oauth_failed";
        return res.redirect(
          `${frontendUrl}/login?error=${encodeURIComponent(errorCode)}&message=${encodeURIComponent(err.message)}`
        );
      }
    }),
  };
};
