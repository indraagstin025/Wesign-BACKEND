import AuthError from "../../../errors/AuthError.js";
import CommonError from "../../../errors/CommonError.js";
import GoogleOAuthService from "../../../infrastructure/auth/GoogleOAuthService.js";

/**
 * @class HandleGoogleCallback
 * @description Use Case untuk menangani penukaran kode otorisasi Google OAuth 2.0,
 * pengambilan profil pengguna terverifikasi, dan auto-provisioning akun ke basis data.
 */
export default class HandleGoogleCallback {
  /**
   * @param {import("../../../repository/interface/AuthRepository.js").default} authRepository
   * @param {import("../../../infrastructure/auth/GoogleOAuthService.js").GoogleOAuthService} [googleOAuthService]
   */
  constructor(authRepository, googleOAuthService = null) {
    if (!authRepository) {
      throw CommonError.InternalServerError("AuthRepository harus disediakan.");
    }
    this.authRepository = authRepository;
    this.googleOAuthService = googleOAuthService || new GoogleOAuthService();
  }

  /**
   * Mengeksekusi penukaran authorization code dengan profil Google dan sesi aplikasi.
   * @param {string|{ code: string, fingerprint?: object }} params
   * @param {object} [maybeFingerprint]
   * @returns {Promise<{ session: object, user: object }>}
   */
  async execute(params, maybeFingerprint = {}) {
    let code;
    let fingerprint = maybeFingerprint;

    if (typeof params === "object" && params !== null) {
      code = params.code;
      fingerprint = params.fingerprint || maybeFingerprint;
    } else if (typeof params === "string") {
      code = params;
    } else {
      throw AuthError.InvalidCredentials("Authorization code Google tidak ditemukan.");
    }

    if (!code || typeof code !== "string" || code.trim() === "") {
      throw AuthError.InvalidCredentials("Authorization code Google tidak valid atau kosong.");
    }

    // 1. Tukarkan authorization code dengan OAuth tokens (access_token, id_token)
    const tokens = await this.googleOAuthService.exchangeCodeForTokens(code.trim());

    if (!tokens || !tokens.access_token) {
      throw AuthError.InvalidCredentials("Gagal memperoleh access token dari Google OAuth.");
    }

    // 2. Ambil informasi profil user dari Google UserInfo endpoint
    const googleProfile = await this.googleOAuthService.getUserInfo(tokens.access_token);

    if (!googleProfile || googleProfile.isVerified !== true) {
      throw AuthError.EmailNotVerified("Email akun Google belum diverifikasi.");
    }

    // 3. Provisioning atau sinkronisasi user di database via auth repository
    return await this.authRepository.handleGoogleAuth(googleProfile, fingerprint);
  }
}
