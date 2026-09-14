import { withNetworkRetry } from "../../utils/networkRetry.js";
import AuthError from "../../errors/AuthError.js";

/**
 * @class GoogleOAuthService
 * @description Layanan infrastruktur integrasi Google Identity Services (OAuth 2.0).
 * Menggunakan native fetch Node.js, mendukung pembentukan URL otorisasi,
 * penukaran authorization code dengan token, dan pengambilan profil pengguna.
 */
export class GoogleOAuthService {
  /**
   * @param {object} [config]
   * @param {string} [config.clientId] - Google OAuth Client ID
   * @param {string} [config.clientSecret] - Google OAuth Client Secret
   * @param {string} [config.callbackUrl] - Google OAuth Redirect URI
   * @param {number} [config.timeoutMs] - Request timeout in milliseconds (default: 10000)
   * @param {typeof fetch} [config.fetchFn] - Injected fetch function for testing / isolation
   */
  constructor({
    clientId,
    clientSecret,
    callbackUrl,
    timeoutMs,
    fetchFn,
  } = {}) {
    this.clientId = clientId !== undefined ? clientId : process.env.GOOGLE_CLIENT_ID;
    this.clientSecret = clientSecret !== undefined ? clientSecret : process.env.GOOGLE_CLIENT_SECRET;
    this.callbackUrl = callbackUrl !== undefined ? callbackUrl : process.env.GOOGLE_CALLBACK_URL;
    this.timeoutMs = Number.parseInt(
      String(timeoutMs || process.env.GOOGLE_OAUTH_TIMEOUT_MS || "10000"),
      10
    );
    this.fetch = fetchFn || globalThis.fetch.bind(globalThis);
  }

  /**
   * Menghasilkan URL otorisasi Google OAuth 2.0 dengan anti-CSRF state token.
   * @param {string} state - Token acak unik untuk memvalidasi callback (Anti-CSRF)
   * @param {object} [options]
   * @param {string} [options.scope] - Scope izin (default: "openid email profile")
   * @param {string} [options.accessType] - Tipe akses (default: "offline")
   * @param {string} [options.prompt] - Prompt user (default: "select_account")
   * @returns {string} URL Otorisasi lengkap Google
   */
  getAuthorizationUrl(state, options = {}) {
    if (!state || typeof state !== "string" || state.trim() === "") {
      throw AuthError.InvalidCredentials("Parameter 'state' wajib diisi sebagai string unik anti-CSRF.");
    }
    if (!this.clientId) {
      throw new Error("GOOGLE_CLIENT_ID belum dikonfigurasi di environment variable.");
    }
    if (!this.callbackUrl) {
      throw new Error("GOOGLE_CALLBACK_URL belum dikonfigurasi di environment variable.");
    }

    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.callbackUrl,
      response_type: "code",
      scope: options.scope || "openid email profile",
      access_type: options.accessType || "offline",
      prompt: options.prompt || "select_account",
      state: state.trim(),
    });

    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  /**
   * Menukarkan authorization code dari Google Callback dengan OAuth tokens (access_token, id_token).
   * @param {string} code - Authorization code dari callback URL
   * @returns {Promise<{ access_token: string, id_token: string, refresh_token?: string, token_type: string, expires_in: number }>}
   */
  async exchangeCodeForTokens(code) {
    if (!code || typeof code !== "string" || code.trim() === "") {
      throw AuthError.InvalidCredentials("Authorization code dari Google wajib diisi.");
    }
    if (!this.clientId || !this.clientSecret || !this.callbackUrl) {
      throw new Error("Kredensial Google OAuth (Client ID, Client Secret, Callback URL) belum lengkap.");
    }

    const body = new URLSearchParams({
      code: code.trim(),
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: this.callbackUrl,
      grant_type: "authorization_code",
    });

    return withNetworkRetry(
      async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const res = await this.fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: body.toString(),
            signal: controller.signal,
          });

          const data = await res.json().catch(() => ({}));

          if (!res.ok) {
            const errorMsg =
              data.error_description || data.error || `HTTP ${res.status} ${res.statusText}`;
            const err = new Error(`Google token exchange failed: ${errorMsg}`);
            err.status = res.status;
            throw err;
          }

          return data;
        } finally {
          clearTimeout(timeout);
        }
      },
      { label: "GoogleOAuth:exchangeTokens", maxRetries: 2 }
    );
  }

  /**
   * Mengambil data profil terverifikasi pengguna dari Google API menggunakan Access Token.
   * @param {string} accessToken - Google Access Token
   * @returns {Promise<{ googleId: string, email: string, name: string, picture: string | null, isVerified: boolean }>}
   */
  async getUserInfo(accessToken) {
    if (!accessToken || typeof accessToken !== "string" || accessToken.trim() === "") {
      throw AuthError.InvalidCredentials("Access token Google wajib diisi.");
    }

    return withNetworkRetry(
      async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const res = await this.fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
            method: "GET",
            headers: {
              Authorization: `Bearer ${accessToken.trim()}`,
            },
            signal: controller.signal,
          });

          const data = await res.json().catch(() => ({}));

          if (!res.ok) {
            const errorMsg =
              data.error_description || data.error || `HTTP ${res.status} ${res.statusText}`;
            const err = new Error(`Failed to fetch Google user info: ${errorMsg}`);
            err.status = res.status;
            throw err;
          }

          if (!data.sub || !data.email) {
            throw new Error("Data profil dari Google tidak lengkap (sub atau email tidak ditemukan).");
          }

          return {
            googleId: String(data.sub),
            email: data.email.toLowerCase().trim(),
            name: data.name ? data.name.trim() : data.email.split("@")[0],
            picture: data.picture || null,
            isVerified: Boolean(data.email_verified),
          };
        } finally {
          clearTimeout(timeout);
        }
      },
      { label: "GoogleOAuth:getUserInfo", maxRetries: 2 }
    );
  }
}

export default GoogleOAuthService;
