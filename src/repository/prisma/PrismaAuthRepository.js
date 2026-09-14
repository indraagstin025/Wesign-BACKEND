import AuthRepository from "../interface/AuthRepository.js";
import AuthError from "../../errors/AuthError.js";
import CommonError from "../../errors/CommonError.js";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { getRedisClient } from "../../config/redisClient.js";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;
const REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET;
const RESET_TOKEN_SECRET = process.env.RESET_TOKEN_SECRET || ACCESS_TOKEN_SECRET;

if (!ACCESS_TOKEN_SECRET || !REFRESH_TOKEN_SECRET) {
  throw new Error("ACCESS_TOKEN_SECRET dan REFRESH_TOKEN_SECRET harus didefinisikan di environment variables.");
}

// ✅ Redis Key Prefixes & TTL Constants
const REDIS_RT_PREFIX = "rt:";              // rt:<token_string>
const REDIS_RT_USER_SET = "rt_user:";       // rt_user:<userId> → Set of active tokens
const REDIS_RT_REVOKED_PREFIX = "rt_revoked:"; // rt_revoked:<token_string> → Token Reuse Detection
const REFRESH_TOKEN_TTL = 7 * 24 * 60 * 60; // 7 Hari dalam detik (604800)
const REVOKED_TOKEN_TTL = 8 * 24 * 60 * 60; // 8 Hari (sedikit lebih lama untuk detection window)
const REFRESH_REUSE_GRACE_SECONDS = 10; // [H-10] window benign rotation race

// Precomputed valid bcrypt hash (cost 10) untuk constant-time dummy compare (mencegah timing attack / user enumeration)
const DUMMY_BCRYPT_HASH = "$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUUabcdefghijk";
const MAX_LOGIN_ATTEMPTS_PER_ACCOUNT = 5;
const ACCOUNT_LOCKOUT_WINDOW_SECONDS = 15 * 60; // 15 menit lockout window

class PrismaAuthRepository extends AuthRepository {
  /**
   * @param {import("@prisma/client").PrismaClient} prismaClient
   * @param {object} [options]
   * @param {import("../../infrastructure/email/EmailService.js").EmailService} [options.emailService]
   */
  constructor(prismaClient, { emailService = null } = {}) {
    super();
    if (!prismaClient) {
      throw CommonError.InternalServerError("PrismaClient harus disediakan.");
    }
    this.prisma = prismaClient;
    this.emailService = emailService;
  }

  // --- HELPER UNTUK TOKEN ---
  _generateAccessToken(user) {
    return jwt.sign(
      { userId: user.id, email: user.email, isSuperAdmin: user.isSuperAdmin },
      ACCESS_TOKEN_SECRET,
      { expiresIn: "15m" } // ⏱️ Token pendek: 15 menit
    );
  }

  _generateRefreshToken(user) {
    return jwt.sign(
      { 
        userId: user.id,
        jti: crypto.randomUUID(), // Unique Identifier
        iat_ms: Date.now() // Menambahkan milidetik agar benar-benar unik meskipun login berurutan
      },
      REFRESH_TOKEN_SECRET,
      { expiresIn: "7d" } // Token panjang untuk refresh
    );
  }

  // =============================================
  // ✅ REDIS HELPERS UNTUK REFRESH TOKEN
  // =============================================

  /**
   * Menyimpan Refresh Token ke Redis.
   * Key utama: rt:<token> → JSON data (userId, fingerprint)
   * Set tracking: rt_user:<userId> → kumpulan token milik user
   */
  async _saveRefreshTokenToRedis(token, userId, fingerprint = {}) {
    const redis = getRedisClient();
    if (!redis) return; // Fallback: skip jika Redis tidak tersedia

    const data = JSON.stringify({
      userId,
      ipAddress: fingerprint.ip || null,
      userAgent: fingerprint.userAgent || null,
      createdAt: new Date().toISOString(),
    });

    await Promise.all([
      redis.setEx(`${REDIS_RT_PREFIX}${token}`, REFRESH_TOKEN_TTL, data),
      redis.sAdd(`${REDIS_RT_USER_SET}${userId}`, token),
      redis.expire(`${REDIS_RT_USER_SET}${userId}`, REFRESH_TOKEN_TTL),
    ]);
  }

  /**
   * Mengambil data Refresh Token dari Redis.
   */
  async _getRefreshTokenFromRedis(token) {
    const redis = getRedisClient();
    if (!redis) return null;
    const raw = await redis.get(`${REDIS_RT_PREFIX}${token}`);
    return raw ? JSON.parse(raw) : null;
  }

  /**
   * Mencabut (Revoke) satu Refresh Token.
   * Pindahkan ke daftar revoked (untuk Token Reuse Detection) lalu hapus key asli.
   */
  async _revokeRefreshToken(token, userId) {
    const redis = getRedisClient();
    if (!redis) return;
    // Tandai sebagai revoked (dengan TTL lebih panjang untuk detection window)
    await redis.setEx(`${REDIS_RT_REVOKED_PREFIX}${token}`, REVOKED_TOKEN_TTL, "revoked");
    // Hapus key aktif
    await redis.del(`${REDIS_RT_PREFIX}${token}`);
    // Hapus dari set user
    if (userId) await redis.sRem(`${REDIS_RT_USER_SET}${userId}`, token);
  }

  /**
   * Mencabut SEMUA Refresh Token milik seorang user.
   * Digunakan saat Token Reuse terdeteksi (keamanan darurat).
   */
  async _revokeAllUserTokens(userId) {
    const redis = getRedisClient();
    if (!redis) return;
    const tokens = await redis.sMembers(`${REDIS_RT_USER_SET}${userId}`);
    for (const token of tokens) {
      await redis.setEx(`${REDIS_RT_REVOKED_PREFIX}${token}`, REVOKED_TOKEN_TTL, "revoked");
      await redis.del(`${REDIS_RT_PREFIX}${token}`);
    }
    await redis.del(`${REDIS_RT_USER_SET}${userId}`);
  }

  /**
   * Mengecek apakah token pernah di-revoke (untuk Token Reuse Detection).
   */
  async _isTokenRevoked(token) {
    const redis = getRedisClient();
    if (!redis) return false;
    const result = await redis.get(`${REDIS_RT_REVOKED_PREFIX}${token}`);
    return result === "revoked";
  }

  // =============================================
  // ✅ MAIN AUTH METHODS
  // =============================================

  async registerUser(email, password, additionalData) {
    try {
      const existingUser = await this.prisma.user.findUnique({ where: { email } });
      if (existingUser) {
        if (existingUser.deletedAt) {
          throw AuthError.EmailAlreadyExist("Email ini terikat dengan akun yang telah dinonaktifkan. Hubungi admin.");
        }
        throw AuthError.EmailAlreadyExist("Email sudah terdaftar.");
      }

      const hashedPassword = await bcrypt.hash(password, 10);

      const newUser = await this.prisma.user.create({
        data: {
          id: crypto.randomUUID(),
          email,
          password: hashedPassword,
          name: additionalData?.name || email.split("@")[0],
          company: additionalData?.isCompany ? additionalData?.name : null,
          phoneNumber: additionalData?.phoneNumber,
          address: additionalData?.address,
        },
        select: { id: true, email: true, name: true }
      });

      // --- EMAIL VERIFICATION (Anti-Replay VerificationToken) ---
      const dbVerifyToken = await this.createVerificationToken(newUser.id, "EMAIL_VERIFICATION", {
        expiresInSeconds: 24 * 3600,
      });

      const verifyBaseUrl = process.env.VERIFY_EMAIL_URL || "http://localhost:5173/verify-email";
      const verifyUrl = `${verifyBaseUrl}?token=${dbVerifyToken.token}`;

      let emailSent = false;
      if (this.emailService) {
        const result = await this.emailService.sendVerificationEmail(email, verifyUrl, newUser.name);
        emailSent = Boolean(result);
      }

      if (!emailSent) {
        console.log(`\n========================================================================`);
        console.log(`⚠️  [EMAIL NOTICE] Email verifikasi tidak terkirim via Resend API.`);
        console.log(`💡 Info: Akun Resend (free/testing) hanya mengizinkan pengiriman ke email terdaftar (indraagustin65@gmail.com).`);
        console.log(`🔗 Gunakan tautan verifikasi manual berikut untuk aktivasi akun:`);
        console.log(`   Email : ${email}`);
        console.log(`   URL   : ${verifyUrl}`);
        console.log(`========================================================================\n`);
      }
      // --------------------------

      return newUser;
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw CommonError.DatabaseError("Gagal menyimpan data pengguna.");
    }
  }

  async loginUser(email, password, fingerprint = {}) {
    try {
      const normalizedEmail = (email || "").toLowerCase().trim();
      const redis = getRedisClient();
      const failKey = `auth:failed_attempts:${normalizedEmail}`;

      // 1. [DEFENSE] Cek apakah akun sedang terkunci karena brute-force berulang
      if (redis) {
        try {
          const attempts = await redis.get(failKey);
          if (attempts && parseInt(attempts, 10) >= MAX_LOGIN_ATTEMPTS_PER_ACCOUNT) {
            const ttl = await redis.ttl(failKey);
            const waitMinutes = Math.max(1, Math.ceil(ttl / 60));
            throw AuthError.AccountLocked(
              `Akun sementara dikunci karena terlalu banyak percobaan login yang gagal. Silakan coba lagi setelah ${waitMinutes} menit.`
            );
          }
        } catch (lockCheckErr) {
          if (lockCheckErr.statusCode === 429) throw lockCheckErr;
          // Redis error is non-fatal, proceed with auth
        }
      }

      const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });

      // [DEFENSE] Cek apakah akun dihapus (soft delete)
      if (user && user.deletedAt) {
        await bcrypt.compare(password || "", DUMMY_BCRYPT_HASH);
        throw AuthError.InvalidCredentials("Akun ini telah dinonaktifkan atau dihapus. Silakan hubungi admin.");
      }

      // 2. [DEFENSE] Mencegah User Enumeration via Timing Attack:
      // Bila user tidak ditemukan atau terdaftar via OAuth (tidak punya password), jalankan dummy bcrypt
      // agar waktu respons konstan (~100ms) dan penyerang tidak bisa mendeteksi eksistensi email.
      if (!user || !user.password) {
        await bcrypt.compare(password || "", DUMMY_BCRYPT_HASH);
        if (redis) {
          try {
            const fails = await redis.incr(failKey);
            if (fails === 1) await redis.expire(failKey, ACCOUNT_LOCKOUT_WINDOW_SECONDS);
          } catch { /* non-fatal */ }
        }
        if (user && !user.password) {
          throw AuthError.InvalidCredentials("Akun ini terdaftar via Google. Harap gunakan tombol Login Google.");
        }
        throw AuthError.InvalidCredentials("Email atau password tidak ditemukan.");
      }

      const isPasswordValid = await bcrypt.compare(password, user.password);
      if (!isPasswordValid) {
        if (redis) {
          try {
            const fails = await redis.incr(failKey);
            if (fails === 1) await redis.expire(failKey, ACCOUNT_LOCKOUT_WINDOW_SECONDS);
          } catch { /* non-fatal */ }
        }
        throw AuthError.InvalidCredentials("Email atau password tidak ditemukan.");
      }

      // Login berhasil -> reset hitungan kegagalan login di Redis
      if (redis) {
        try {
          await redis.del(failKey);
        } catch { /* non-fatal */ }
      }

      // Check status keaktifan user
      if (user.userStatus && user.userStatus !== "ACTIVE" && user.userStatus !== "FREE") {
        throw AuthError.InvalidCredentials(
          `Akun Anda telah ${user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}. Hubungi admin untuk informasi lebih lanjut.`
        );
      }

      if (!user.isVerified) {
        throw AuthError.EmailNotVerified("Silakan verifikasi email Anda terlebih dahulu.");
      }

      const accessToken = this._generateAccessToken(user);
      const refreshToken = this._generateRefreshToken(user);

      const persistDb = this.prisma.refreshToken.create({
        data: {
          token: refreshToken,
          userId: user.id,
          ipAddress: fingerprint.ip,
          userAgent: fingerprint.userAgent,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        }
      }).catch((err) => {
        console.warn("[AUTH] Gagal persist refresh token ke Postgres:", err.message);
      });

      const persistRedis = this._saveRefreshTokenToRedis(refreshToken, user.id, fingerprint);

      const updateLastLogin = this.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      }).catch((err) => {
        console.warn("[AUTH] Gagal update lastLoginAt:", err.message);
      });

      await Promise.all([persistDb, persistRedis, updateLastLogin]);

      return {
        session: { access_token: accessToken, refresh_token: refreshToken, expires_in: 900 },
        user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
      };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error.code === 'P1001' || error.name === 'PrismaClientInitializationError') {
        throw error;
      }
      throw CommonError.InternalServerError("Terjadi kesalahan pada server saat mencoba masuk.");
    }
  }

  async refreshToken(oldToken, fingerprint = {}) {
    try {
      // 1. Verifikasi JWT signature & expiry
      this._verifyRefreshJwt(oldToken);

      // 2. Cari token di DB
      const storedToken = await this._findStoredRefreshToken(oldToken);

      // 3. 🛡️ TOKEN REUSE DETECTION dengan GRACE PERIOD
      if (storedToken.isRevoked) {
        return await this._handleRevokedRefreshToken(storedToken);
      }

      // 4. ROTASI TOKEN normal
      return await this._rotateRefreshToken(storedToken, oldToken, fingerprint);
    } catch (error) {
      if (error instanceof AuthError) throw error;
      console.error("Refresh Error:", error.message);
      throw AuthError.InvalidToken("Sesi berakhir. Silakan login kembali.");
    }
  }

  /**
   * @private
   * Verifikasi signature & expiry refresh JWT. Map error ke AuthError.
   * @returns {object} decoded payload
   */
  _verifyRefreshJwt(oldToken) {
    try {
      return jwt.verify(oldToken, REFRESH_TOKEN_SECRET);
    } catch (jwtError) {
      if (jwtError.name === 'TokenExpiredError') {
        throw AuthError.SessionExpired("Refresh token telah kadaluarsa. Silakan login kembali.");
      }
      throw AuthError.InvalidToken("Refresh token tidak valid.");
    }
  }

  /**
   * @private
   * Ambil refresh token row + user dari DB. Throw bila tidak ditemukan.
   */
  async _findStoredRefreshToken(oldToken) {
    const storedToken = await this.prisma.refreshToken.findUnique({
      where: { token: oldToken },
      include: { user: true }
    });
    if (!storedToken) {
      throw AuthError.InvalidToken("Refresh token tidak ditemukan. Silakan login kembali.");
    }
    if (!storedToken.user || storedToken.user.deletedAt) {
      throw AuthError.InvalidToken("Akun pengguna tidak ditemukan atau telah dinonaktifkan.");
    }
    return storedToken;
  }

  /**
   * @private
   * True bila revokedAt masih dalam window grace (benign rotation race).
   */
  _isWithinRefreshReuseGrace(storedToken) {
    const revokedAt = storedToken.revokedAt;
    return Boolean(
      revokedAt &&
        (Date.now() - new Date(revokedAt).getTime()) < REFRESH_REUSE_GRACE_SECONDS * 1000,
    );
  }

  /**
   * @private
   * Coba bangun session dari token replacement bila reuse masih benign.
   * @returns {Promise<object|null>} response session atau null bila tidak applicable.
   */
  async _tryBuildReplacementRefreshSession(storedToken) {
    if (!this._isWithinRefreshReuseGrace(storedToken) || !storedToken.replacedById) {
      return null;
    }

    // Benign reuse — kembalikan token replacement (yang sudah ada).
    const replacement = await this.prisma.refreshToken.findUnique({
      where: { id: storedToken.replacedById },
      include: { user: true },
    });
    if (!replacement || replacement.isRevoked || replacement.expiresAt <= new Date()) {
      return null;
    }

    console.warn(`[AUTH] Benign refresh reuse dalam ${REFRESH_REUSE_GRACE_SECONDS}s grace untuk user ${storedToken.userId} — re-issue dari replacement.`);
    const user = replacement.user;
    const newAccessToken = this._generateAccessToken(user);
    return {
      session: { access_token: newAccessToken, refresh_token: replacement.token, expires_in: 900 },
      user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
    };
  }

  /**
   * @private
   * Handle token yang sudah revoked: benign reuse → replacement session,
   * selain itu → token theft, cabut semua sesi user.
   *
   * [H-10] Sebelumnya: setiap token revoked yang dipakai ulang langsung
   *   revoke ALL sesi user — agresif untuk skenario benign multi-tab di
   *   mana 2 tab refresh hampir bersamaan, salah satu lihat token revoked
   *   dari tab lain dan ter-trigger.
   *
   *   Sekarang: cek `revokedAt` — kalau revoke baru terjadi dalam
   *   GRACE_SECONDS terakhir, asumsikan benign rotation race. Re-issue
   *   token dari `replacedById` (token baru yang sudah dibuat sebelumnya)
   *   alih-alih revoke semua. Bila revoked > grace period → masih asumsi
   *   theft, revoke semua sesuai pattern semula.
   */
  async _handleRevokedRefreshToken(storedToken) {
    const replacementSession = await this._tryBuildReplacementRefreshSession(storedToken);
    if (replacementSession) return replacementSession;

    // Reuse di luar grace period atau replacement tidak valid → token theft.
    console.warn(`[SECURITY] Token reuse terdeteksi untuk user ${storedToken.userId} (di luar grace ${REFRESH_REUSE_GRACE_SECONDS}s). Mencabut semua sesi.`);
    await this.prisma.refreshToken.updateMany({
      where: { userId: storedToken.userId, isRevoked: false },
      data: { isRevoked: true, revokedAt: new Date() }
    });
    throw AuthError.InvalidToken(
      "Aktivitas mencurigakan terdeteksi. Semua sesi telah dicabut untuk keamanan. Silakan login kembali."
    );
  }

  /**
   * @private
   * Rotasi token normal — Atomic transaction.
   *   [H-10] Track replacement chain (replacedById + revokedAt) agar
   *   benign reuse di tab lain bisa dideteksi via grace period.
   *
   *   Catatan: Redis hanya dipakai sebagai cache for fast lookup di
   *   loginUser. Source of truth untuk reuse detection adalah Postgres
   *   (storedToken.isRevoked / revokedAt / replacedById). Sebelumnya
   *   ada double-check ke Redis di sini yang bikin login fresh gagal
   *   refresh kalau Redis miss (cache evict, restart, dll).
   */
  async _rotateRefreshToken(storedToken, oldToken, fingerprint) {
    const user = storedToken.user;
    const newAccessToken = this._generateAccessToken(user);
    const newRefreshToken = this._generateRefreshToken(user);

    await this.prisma.$transaction(async (tx) => {
      // Create token baru DULU agar dapat ID-nya untuk replacedById.
      const newRow = await tx.refreshToken.create({
        data: {
          token: newRefreshToken,
          userId: user.id,
          ipAddress: fingerprint.ip,
          userAgent: fingerprint.userAgent,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
        }
      });

      // Revoke token lama dengan timestamp + replacedById.
      await tx.refreshToken.update({
        where: { id: storedToken.id },
        data: {
          isRevoked: true,
          revokedAt: new Date(),
          replacedById: newRow.id,
        }
      });
    });

    // Sync Redis cache: tambah token baru, revoke yang lama.
    // Best-effort — kalau Redis gagal, refresh tetap sukses karena
    // Postgres adalah source of truth.
    await this._saveRefreshTokenToRedis(newRefreshToken, user.id, fingerprint);
    await this._revokeRefreshToken(oldToken, storedToken.userId);

    return {
      session: { access_token: newAccessToken, refresh_token: newRefreshToken, expires_in: 900 },
      user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
    };
  }

  async logoutUser(userId, token) {
    if (token) {
      // Revoke (bukan delete) agar token reuse detection tetap bisa mendeteksi
      // jika token yang sudah di-logout dipakai ulang oleh attacker.
      await this.prisma.refreshToken.updateMany({
        where: { token, userId },
        data: { isRevoked: true }
      }).catch((err) => {
        console.warn(`[Auth] Gagal revoke refresh token saat logout:`, err.message);
      });
    }
    return { success: true, message: "Berhasil keluar dan sesi dicabut." };
  }

  // =============================================
  // ✅ VERIFICATION TOKENS (Anti-Replay Security)
  // =============================================

  /**
   * Membuat token verifikasi single-use (anti-replay) yang disimpan di tabel verification_tokens.
   * Mendukung tipe: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET' | 'OTP_WHATSAPP'
   *
   * @param {string} userId - UUID user pemilik token
   * @param {string} type - Tipe token ('EMAIL_VERIFICATION' | 'PASSWORD_RESET' | 'OTP_WHATSAPP')
   * @param {object} [options]
   * @param {number} [options.expiresInSeconds=900] - Default 15 menit (900 detik)
   * @param {boolean} [options.isOtp=false] - Jika true, generate 6-digit numeric OTP
   * @returns {Promise<object>} Objek VerificationToken yang tersimpan
   */
  async createVerificationToken(userId, type, { expiresInSeconds = 900, isOtp = false } = {}) {
    if (!userId || !type) {
      throw CommonError.BadRequest("userId dan type wajib disediakan untuk membuat VerificationToken.");
    }

    // Generate token string: 6-digit numeric OTP atau cryptographically random hex (64 chars)
    let tokenString;
    if (isOtp || type === "OTP_WHATSAPP") {
      tokenString = String(crypto.randomInt(100000, 999999));
    } else {
      tokenString = crypto.randomBytes(32).toString("hex");
    }

    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

    // Tandai token lama bertipe sama milik user ini yang belum terpakai sebagai kadaluwarsa/isUsed: true
    // agar hanya token terbaru yang aktif
    await this.prisma.verificationToken.updateMany({
      where: { userId, type, isUsed: false },
      data: { isUsed: true },
    }).catch(() => { /* non-fatal */ });

    const verificationToken = await this.prisma.verificationToken.create({
      data: {
        id: crypto.randomUUID(),
        userId,
        token: tokenString,
        type,
        expiresAt,
        isUsed: false,
      },
    });

    return verificationToken;
  }

  /**
   * Memvalidasi dan langsung mengonsumsi token verifikasi (Anti-Replay Protection).
   * Token yang sudah divalidasi akan otomatis di-update menjadi isUsed: true.
   *
   * @param {string} tokenString - String token atau kode OTP
   * @param {string} [expectedType] - Validasi opsional terhadap tipe token
   * @returns {Promise<{ token: object, user: object }>}
   */
  async verifyAndConsumeToken(tokenString, expectedType = null) {
    if (!tokenString) {
      throw AuthError.InvalidToken("Token verifikasi tidak boleh kosong.");
    }

    const record = await this.prisma.verificationToken.findUnique({
      where: { token: tokenString },
      include: { user: true },
    });

    if (!record) {
      throw AuthError.InvalidToken("Token verifikasi tidak ditemukan atau tidak valid.");
    }

    if (expectedType && record.type !== expectedType) {
      throw AuthError.InvalidToken(`Tipe token verifikasi tidak valid (diharapkan ${expectedType}).`);
    }

    if (record.isUsed) {
      throw AuthError.InvalidToken("Token verifikasi ini sudah pernah digunakan (anti-replay). Silakan ajukan permintaan baru.");
    }

    if (new Date() > new Date(record.expiresAt)) {
      throw AuthError.InvalidToken("Token verifikasi telah kedaluwarsa. Silakan ajukan permintaan baru.");
    }

    if (!record.user || record.user.deletedAt) {
      throw AuthError.InvalidCredentials("Akun pengguna terkait telah dinonaktifkan atau dihapus.");
    }

    if (record.user.userStatus && record.user.userStatus !== "ACTIVE" && record.user.userStatus !== "FREE") {
      throw AuthError.InvalidCredentials(
        `Akun pengguna terkait telah ${record.user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}.`
      );
    }

    // Konsumsi token (Anti-Replay): update isUsed menjadi true
    const consumedToken = await this.prisma.verificationToken.update({
      where: { id: record.id },
      data: { isUsed: true },
    });

    return { token: consumedToken, user: record.user };
  }

  async forgotPassword(email) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.deletedAt) {
      return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim." };
    }

    // Buat database-backed VerificationToken anti-replay (berlaku 15 menit)
    const dbToken = await this.createVerificationToken(user.id, "PASSWORD_RESET", { expiresInSeconds: 900 });

    // Kirim email reset password via EmailService
    const resetBaseUrl = process.env.RESET_PASSWORD_URL || "http://localhost:5173/reset-password";
    const resetUrl = `${resetBaseUrl}?token=${dbToken.token}`;

    let emailSent = false;
    if (this.emailService) {
      const result = await this.emailService.sendResetPasswordEmail(email, resetUrl, user.name);
      emailSent = Boolean(result);
    }

    if (!emailSent) {
      console.log(`\n========================================================================`);
      console.log(`⚠️  [EMAIL NOTICE] Email reset password tidak terkirim via Resend API.`);
      console.log(`💡 Info: Akun Resend (free/testing) hanya mengizinkan pengiriman ke email terdaftar (indraagustin65@gmail.com).`);
      console.log(`🔗 Gunakan tautan reset password berikut:`);
      console.log(`   Email : ${email}`);
      console.log(`   URL   : ${resetUrl}`);
      console.log(`========================================================================\n`);
    }

    return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim." };
  }

  async resetPassword(token, newPassword) {
    try {
      let user;

      // 1. Cek apakah token tersimpan di basis data VerificationToken (Single-Use Anti-Replay)
      const dbToken = await this.prisma.verificationToken.findUnique({
        where: { token },
        include: { user: true },
      });

      if (dbToken) {
        const consumed = await this.verifyAndConsumeToken(token, "PASSWORD_RESET");
        user = consumed.user;
      } else {
        // Fallback backward-compatible: verifikasi JWT legacy
        const decoded = jwt.verify(token, RESET_TOKEN_SECRET);
        if (decoded.action !== "reset_password") {
          throw AuthError.InvalidToken("Token tidak sah untuk reset password.");
        }
        user = await this.prisma.user.findUnique({ where: { id: decoded.userId } });
        if (!user || user.deletedAt) throw AuthError.UserNotFound("Pengguna tidak ditemukan.");
      }

      // Cek apakah password baru sama dengan password lama
      if (user.password) {
        const isSamePassword = await bcrypt.compare(newPassword, user.password);
        if (isSamePassword) {
          throw AuthError.PasswordTooWeak("Password baru tidak boleh sama dengan password lama. Silakan gunakan password yang berbeda.");
        }
      }

      const hashedPassword = await bcrypt.hash(newPassword, 10);

      await this.prisma.user.update({
        where: { id: user.id },
        data: { password: hashedPassword },
      });

      // ✅ [REDIS] Cabut semua refresh token aktif (user harus login ulang dengan password baru)
      await this._revokeAllUserTokens(user.id);

      return { message: "Kata sandi Anda berhasil diperbarui. Silakan login kembali dengan kata sandi baru." };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error.name === "TokenExpiredError") {
        throw AuthError.ResetPasswordExpired("Link reset kata sandi telah kedaluwarsa. Silakan request kembali.");
      }
      throw AuthError.InvalidToken(error.message || "Link reset kata sandi tidak valid atau rusak.");
    }
  }

  async verifyEmail(token) {
    try {
      let user;

      // 1. Cek apakah token tersimpan di basis data VerificationToken (Single-Use Anti-Replay)
      const dbToken = await this.prisma.verificationToken.findUnique({
        where: { token },
        include: { user: true },
      });

      if (dbToken) {
        const consumed = await this.verifyAndConsumeToken(token, "EMAIL_VERIFICATION");
        user = consumed.user;
      } else {
        // Fallback backward-compatible: verifikasi JWT legacy
        const decoded = jwt.verify(token, RESET_TOKEN_SECRET);
        if (decoded.action !== "verify_email") {
          throw AuthError.InvalidToken("Token tidak sah untuk verifikasi email.");
        }
        user = await this.prisma.user.findUnique({ where: { id: decoded.userId } });
        if (!user || user.deletedAt) throw AuthError.UserNotFound("Pengguna tidak ditemukan.");
      }

      if (user.isVerified) {
        return { message: "Email sudah terverifikasi sebelumnya." };
      }

      await this.prisma.user.update({
        where: { id: user.id },
        data: { isVerified: true },
      });

      return { message: "Email berhasil diverifikasi. Anda sekarang dapat login." };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error.name === "TokenExpiredError") {
        throw AuthError.InvalidToken("Link verifikasi email telah kedaluwarsa. Silakan request kembali.");
      }
      throw AuthError.InvalidToken(error.message || "Link verifikasi email tidak valid atau rusak.");
    }
  }

  /**
   * Menangani alur login / registrasi instan Google OAuth 2.0.
   * - Auto-provisioning akun baru (isVerified: true, authProvider: 'google')
   * - Linking akun lama jika email cocok (tautkan googleId)
   * - Blokir jika akun telah di-soft delete atau di-suspend
   * - Penerbitan session JWT Access & Refresh Token
   *
   * @param {object} googleProfile
   * @param {string} googleProfile.googleId - Sub identifier unik Google
   * @param {string} googleProfile.email - Email pengguna dari Google
   * @param {string} [googleProfile.name] - Nama lengkap dari Google
   * @param {string} [googleProfile.picture] - URL foto profil dari Google
   * @param {object} [fingerprint]
   * @param {string} [fingerprint.ip]
   * @param {string} [fingerprint.userAgent]
   * @returns {Promise<{ session: object, user: object }>}
   */
  async handleGoogleAuth(googleProfile, fingerprint = {}) {
    if (!googleProfile || !googleProfile.googleId || !googleProfile.email) {
      throw AuthError.InvalidCredentials("Data profil Google tidak valid atau tidak lengkap.");
    }

    const email = googleProfile.email.toLowerCase().trim();
    const googleId = String(googleProfile.googleId);
    const name = googleProfile.name?.trim() || email.split("@")[0];
    const picture = googleProfile.picture || null;

    try {
      // 1. Cari user berdasarkan email atau googleId (menggunakan findUnique agar tidak ter-bypass soft delete)
      const existingUserByEmail = await this.prisma.user.findUnique({ where: { email } });
      let user = existingUserByEmail;
      if (!user && googleId) {
        user = await this.prisma.user.findUnique({ where: { googleId } });
      }

      // 2. Jika user ditemukan, periksa apakah akun non-aktif / di-soft delete / di-suspend
      if (user) {
        if (user.deletedAt) {
          throw AuthError.InvalidCredentials("Akun ini telah dinonaktifkan atau dihapus. Silakan hubungi admin.");
        }

        if (user.userStatus && user.userStatus !== "ACTIVE" && user.userStatus !== "FREE") {
          throw AuthError.InvalidCredentials(
            `Akun Anda telah ${user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}. Hubungi admin untuk informasi lebih lanjut.`
          );
        }

        // Anomali keamanan: email cocok tapi akun sudah terikat googleId berbeda
        if (user.googleId && user.googleId !== googleId) {
          throw AuthError.InvalidCredentials("Email ini sudah terikat dengan akun Google yang berbeda.");
        }

        // Update data user: tautkan googleId jika belum ada, update lastLoginAt, avatarUrl jika kosong
        user = await this.prisma.user.update({
          where: { id: user.id },
          data: {
            googleId,
            authProvider: user.authProvider === "local" ? "google" : user.authProvider,
            isVerified: true,
            lastLoginAt: new Date(),
            ...(picture && !user.profilePictureUrl ? { profilePictureUrl: picture } : {}),
          },
        });
      } else {
        // 3. User baru -> Auto-provisioning akun baru via Google SSO
        user = await this.prisma.user.create({
          data: {
            id: crypto.randomUUID(),
            email,
            name,
            password: null, // Akun SSO Google tidak memiliki password lokal
            googleId,
            authProvider: "google",
            profilePictureUrl: picture,
            isVerified: true,
            userStatus: "ACTIVE",
            lastLoginAt: new Date(),
          },
        });
      }

      // 4. Terbitkan token sesi (Access Token & Refresh Token)
      const accessToken = this._generateAccessToken(user);
      const refreshToken = this._generateRefreshToken(user);

      const persistDb = this.prisma.refreshToken.create({
        data: {
          token: refreshToken,
          userId: user.id,
          ipAddress: fingerprint?.ip || null,
          userAgent: fingerprint?.userAgent || null,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
      }).catch((err) => {
        console.warn("[AUTH] Gagal persist refresh token ke Postgres:", err.message);
      });

      const persistRedis = this._saveRefreshTokenToRedis(refreshToken, user.id, fingerprint);

      await Promise.all([persistDb, persistRedis]);

      return {
        session: { access_token: accessToken, refresh_token: refreshToken, expires_in: 900 },
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          profilePictureUrl: user.profilePictureUrl || null,
          authProvider: user.authProvider,
          isSuperAdmin: user.isSuperAdmin,
          isVerified: user.isVerified,
          userStatus: user.userStatus,
        },
      };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error.code === "P2002") {
        throw AuthError.InvalidCredentials("Akun Google atau email ini telah digunakan oleh akun lain.");
      }
      throw CommonError.InternalServerError("Terjadi kesalahan pada server saat memproses autentikasi Google.");
    }
  }

  async handleOAuthCallback(googleProfile, fingerprint = {}) {
    return this.handleGoogleAuth(googleProfile, fingerprint);
  }
}

export default PrismaAuthRepository;
