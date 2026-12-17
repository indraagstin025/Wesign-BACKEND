import AuthRepository from "../interface/AuthRepository.js";
import AuthError from "../../errors/AuthError.js";
import CommonError from "../../errors/CommonError.js";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { normalizeEmail } from "../../utils/emailHelper.js";
import { getRedisClient } from "../../config/redisClient.js";
import {
  SESSION_ABSOLUTE_TTL_SECONDS,
  SESSION_IDLE_TTL_SECONDS,
} from "../../utils/authCookieHelper.js";
import {
  ACCESS_TOKEN_EXPIRES_IN,
  REFRESH_TOKEN_EXPIRES_IN,
  jwtSignOptions,
  jwtVerifyOptions,
} from "../../config/authJwt.js";
import {
  hashRefreshToken,
  isUserAgentMismatch,
  normalizeUserAgent,
} from "../../utils/refreshTokenHelper.js";
import { invalidate as invalidateCache } from "../../lib/cache.js";

const getAccessTokenSecret = () => process.env.ACCESS_TOKEN_SECRET;
const getRefreshTokenSecret = () => process.env.REFRESH_TOKEN_SECRET;
const getVerificationTokenPepper = () => process.env.VERIFICATION_TOKEN_PEPPER;

const MIN_AUTH_SECRET_BYTES = 32;
const MIN_AUTH_SECRET_UNIQUE_CHARS = 16;

function assertStrongAuthSecret(name, value) {
  if (!value) {
    throw new Error(`${name} harus didefinisikan di environment variables.`);
  }
  if (value !== value.trim()) {
    throw new Error(`${name} tidak boleh mengandung spasi di awal atau akhir.`);
  }
  if (Buffer.byteLength(value, "utf8") < MIN_AUTH_SECRET_BYTES) {
    throw new Error(`${name} minimal ${MIN_AUTH_SECRET_BYTES} byte (256-bit).`);
  }
  if (new Set(value).size < MIN_AUTH_SECRET_UNIQUE_CHARS) {
    throw new Error(`${name} terlalu lemah; gunakan nilai acak dengan variasi karakter yang cukup.`);
  }
}

export function validateAuthSecrets() {
  if (process.env.NODE_ENV === "test") return;

  const secrets = [
    ["ACCESS_TOKEN_SECRET", getAccessTokenSecret()],
    ["REFRESH_TOKEN_SECRET", getRefreshTokenSecret()],
    ["VERIFICATION_TOKEN_PEPPER", getVerificationTokenPepper()],
  ];

  for (const [name, value] of secrets) {
    assertStrongAuthSecret(name, value);
  }

  if (new Set(secrets.map(([, value]) => value)).size !== secrets.length) {
    throw new Error("ACCESS_TOKEN_SECRET, REFRESH_TOKEN_SECRET, dan VERIFICATION_TOKEN_PEPPER harus berbeda.");
  }
}
validateAuthSecrets();

function hashVerificationToken(token, type) {
  const pepper = getVerificationTokenPepper() || "";
  return crypto.createHmac("sha256", pepper).update(`${type}:${token}`).digest("hex");
}

const REDIS_RT_PREFIX = "rt:";
const REDIS_RT_USER_SET = "rt_user:";
const REDIS_RT_REVOKED_PREFIX = "rt_revoked:";
const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const REVOKED_TOKEN_TTL_SECONDS = 8 * 24 * 60 * 60;
const REFRESH_CONFLICT_WINDOW_SECONDS = 15;
const BCRYPT_COST = 12;

class RefreshRotationConflictError extends Error {
  constructor() {
    super("Refresh token sudah diklaim oleh request lain.");
    this.name = "RefreshRotationConflictError";
  }
}

// Precomputed dummy hash untuk constant-time compare saat user tidak ada.
const DUMMY_BCRYPT_HASH =
  process.env.DUMMY_BCRYPT_HASH ||
  bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), BCRYPT_COST);
const MAX_LOGIN_ATTEMPTS_PER_ACCOUNT = 5;
const ACCOUNT_LOCKOUT_WINDOW_SECONDS = 15 * 60; // 15 menit lockout window
const localLoginFailures = new Map();

const getLocalLoginFailures = (key) => {
  const entry = localLoginFailures.get(key);
  if (!entry) return 0;
  if (entry.expiresAt <= Date.now()) {
    localLoginFailures.delete(key);
    return 0;
  }
  return entry.count;
};

const incrementLocalLoginFailures = (key) => {
  const current = localLoginFailures.get(key);
  if (!current || current.expiresAt <= Date.now()) {
    localLoginFailures.set(key, {
      count: 1,
      expiresAt: Date.now() + ACCOUNT_LOCKOUT_WINDOW_SECONDS * 1000,
    });
    return 1;
  }
  current.count += 1;
  return current.count;
};

const clearLocalLoginFailures = (key) => {
  localLoginFailures.delete(key);
};

class PrismaAuthRepository extends AuthRepository {
  /**
   * @param {import("@prisma/client").PrismaClient} prismaClient
   * @param {object} [options]
   * @param {import("../../infrastructure/email/EmailService.js").EmailService} [options.emailService]
   */
  constructor(prismaClient, { emailService = null, auditService = null } = {}) {
    super();
    if (!prismaClient) {
      throw CommonError.InternalServerError("PrismaClient harus disediakan.");
    }
    this.prisma = prismaClient;
    this.emailService = emailService;
    this.auditService = auditService;
  }

  async _logAuthEvent(action, userId, description, fingerprint = {}) {
    if (!this.auditService || !userId) return;
    try {
      await this.auditService.log(action, userId, userId, description, null, {
        targetType: "USER",
        ipAddress: fingerprint.ip || null,
        userAgent: fingerprint.userAgent || null,
      });
    } catch (error) {
      console.warn(`[AUTH AUDIT] Gagal mencatat ${action}: ${error.message}`);
    }
  }

  // --- HELPER UNTUK TOKEN ---
  _generateAccessToken(user, sessionStartedAt = Math.floor(Date.now() / 1000), rememberMe = false) {
    return jwt.sign(
      {
        userId: user.id,
        email: user.email,
        isSuperAdmin: user.isSuperAdmin,
        session_started_at: sessionStartedAt,
        remember_me: rememberMe,
      },
      getAccessTokenSecret(),
      jwtSignOptions(ACCESS_TOKEN_EXPIRES_IN),
    );
  }

  _generateRefreshToken(user, sessionStartedAt = Math.floor(Date.now() / 1000), rememberMe = false) {
    return jwt.sign(
      {
        userId: user.id,
        jti: crypto.randomUUID(),
        iat_ms: Date.now(),
        session_started_at: sessionStartedAt,
        remember_me: rememberMe,
      },
      getRefreshTokenSecret(),
      jwtSignOptions(REFRESH_TOKEN_EXPIRES_IN),
    );
  }

  _buildSessionMetadata(sessionStartedAt, tokenIssuedAt, rememberMe) {
    return {
      session_expires_at: (sessionStartedAt + SESSION_ABSOLUTE_TTL_SECONDS) * 1000,
      idle_expires_at: (tokenIssuedAt + SESSION_IDLE_TTL_SECONDS) * 1000,
      server_time: Date.now(),
      remember_me: Boolean(rememberMe),
    };
  }

  // =============================================
  // ✅ REDIS HELPERS UNTUK REFRESH TOKEN
  // =============================================

  /**
   * Menyimpan hash refresh token ke Redis. Token mentah tidak pernah
   * dijadikan key. Kegagalan Redis tidak boleh menggagalkan login/refresh;
   * Postgres tetap menjadi source of truth.
   */
  async _saveRefreshTokenToRedis(token, userId, fingerprint = {}) {
    const redis = getRedisClient();
    if (!redis) return false;

    try {
      const tokenHash = hashRefreshToken(token);
      const data = JSON.stringify({
        userId,
        ipAddress: fingerprint.ip || null,
        userAgent: fingerprint.userAgent || null,
        createdAt: new Date().toISOString(),
      });

      await Promise.all([
        redis.setEx(`${REDIS_RT_PREFIX}${tokenHash}`, REFRESH_TOKEN_TTL_SECONDS, data),
        redis.sAdd(`${REDIS_RT_USER_SET}${userId}`, tokenHash),
        redis.expire(`${REDIS_RT_USER_SET}${userId}`, REFRESH_TOKEN_TTL_SECONDS),
      ]);
      return true;
    } catch (error) {
      console.warn(`[AUTH] Gagal menulis refresh token ke Redis: ${error.message}`);
      return false;
    }
  }

  async _revokeRefreshTokenHash(tokenHash, userId) {
    const redis = getRedisClient();
    if (!redis || !tokenHash) return false;

    try {
      await redis.setEx(
        `${REDIS_RT_REVOKED_PREFIX}${tokenHash}`,
        REVOKED_TOKEN_TTL_SECONDS,
        "revoked",
      );
      await redis.del(`${REDIS_RT_PREFIX}${tokenHash}`);
      if (userId) await redis.sRem(`${REDIS_RT_USER_SET}${userId}`, tokenHash);
      return true;
    } catch (error) {
      console.warn(`[AUTH] Gagal mencabut refresh token di Redis: ${error.message}`);
      return false;
    }
  }

  /**
   * Mencabut semua refresh token user di Redis. Set berisi hash, bukan JWT.
   */
  async _revokeAllUserTokens(userId) {
    const redis = getRedisClient();
    if (!redis) return false;

    try {
      const tokenHashes = await redis.sMembers(`${REDIS_RT_USER_SET}${userId}`);
      for (const tokenHash of tokenHashes) {
        await redis.setEx(
          `${REDIS_RT_REVOKED_PREFIX}${tokenHash}`,
          REVOKED_TOKEN_TTL_SECONDS,
          "revoked",
        );
        await redis.del(`${REDIS_RT_PREFIX}${tokenHash}`);
      }
      await redis.del(`${REDIS_RT_USER_SET}${userId}`);
      return true;
    } catch (error) {
      console.warn(`[AUTH] Gagal mencabut semua refresh token di Redis: ${error.message}`);
      return false;
    }
  }

  async _revokeAllUserRefreshTokens(userId, tx = this.prisma) {
    return tx.refreshToken.updateMany({
      where: { userId, isRevoked: false },
      data: { isRevoked: true, revokedAt: new Date() },
    });
  }

  // =============================================
  // ✅ MAIN AUTH METHODS
  // =============================================

  async registerUser(email, password, additionalData) {
    const normalizedEmail = normalizeEmail(email);
    try {
      const existingUser = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
      if (existingUser) {
        // Tetap jalankan bcrypt agar waktu respons tidak membocorkan status email.
        await bcrypt.hash(password, BCRYPT_COST).catch(() => {});
        return { id: null, email: normalizedEmail, name: null, created: false };
      }

      const hashedPassword = await bcrypt.hash(password, BCRYPT_COST);

      const { newUser, dbVerifyToken } = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            id: crypto.randomUUID(),
            email: normalizedEmail,
            password: hashedPassword,
            name: additionalData?.name || normalizedEmail.split("@")[0],
            company: additionalData?.isCompany ? additionalData?.name : null,
            phoneNumber: additionalData?.phoneNumber,
            address: additionalData?.address,
          },
          select: { id: true, email: true, name: true },
        });

        const token = await this.createVerificationToken(
          created.id,
          "EMAIL_VERIFICATION",
          { expiresInSeconds: 24 * 3600 },
          tx,
        );

        return { newUser: created, dbVerifyToken: token };
      });

      const verifyBaseUrl = process.env.VERIFY_EMAIL_URL || "http://localhost:5173/verify-email";
      // Token di fragment, bukan query string: fragment tidak dikirim ke server,
      // tidak ikut Referer, dan tidak tersimpan di log akses.
      const verifyUrl = `${verifyBaseUrl.replace(/#.*$/, "")}#token=${dbVerifyToken.token}`;

      let emailSent = false;
      if (this.emailService) {
        const result = await this.emailService.sendVerificationEmail(normalizedEmail, verifyUrl, newUser.name);
        emailSent = Boolean(result);
      }

      if (!emailSent) {
        console.warn("[AUTH] Layanan pengiriman email tidak aktif atau gagal mengirimkan email verifikasi.");
      }

      return { ...newUser, created: true };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error.code === "P2002") {
        // Race dengan request register lain untuk email yang sama.
        return { id: null, email: normalizedEmail, name: null, created: false };
      }
      throw CommonError.DatabaseError("Gagal menyimpan data pengguna.");
    }
  }

  async loginUser(email, password, fingerprint = {}, options = {}) {
    const rememberMe = Boolean(options.rememberMe);
    try {
      const normalizedEmail = normalizeEmail(email);
      const redis = getRedisClient();
      const failKey = `auth:failed_attempts:${normalizedEmail}:${fingerprint.ip || "unknown"}`;

      // Lockout per email+IP agar penyerang tidak bisa mengunci akun korban
      // hanya dengan mengirim password salah berulang dari satu alamat.
      // Counter lokal tetap aktif bila Redis tidak tersedia.
      const localFailure = localLoginFailures.get(failKey);
      if (getLocalLoginFailures(failKey) >= MAX_LOGIN_ATTEMPTS_PER_ACCOUNT) {
        const remainingMs = localFailure ? localFailure.expiresAt - Date.now() : 0;
        const waitMinutes = Math.max(1, Math.ceil(remainingMs / 60000));
        const lockedUser = await this.prisma.user
          .findUnique({ where: { email: normalizedEmail }, select: { id: true } })
          .catch(() => null);
        await this._logAuthEvent(
          "LOGIN",
          lockedUser?.id,
          "Login ditolak karena akun terkunci sementara.",
          fingerprint,
        );
        throw AuthError.AccountLocked(
          `Terlalu banyak percobaan login. Silakan coba lagi setelah ${waitMinutes} menit.`
        );
      }

      if (redis) {
        try {
          const attempts = await redis.get(failKey);
          if (attempts && parseInt(attempts, 10) >= MAX_LOGIN_ATTEMPTS_PER_ACCOUNT) {
            const ttl = await redis.ttl(failKey);
            const waitMinutes = Math.max(1, Math.ceil(ttl / 60));
            const lockedUser = await this.prisma.user
              .findUnique({ where: { email: normalizedEmail }, select: { id: true } })
              .catch(() => null);
            await this._logAuthEvent(
              "LOGIN",
              lockedUser?.id,
              "Login ditolak karena akun terkunci sementara.",
              fingerprint,
            );
            throw AuthError.AccountLocked(
              `Terlalu banyak percobaan login. Silakan coba lagi setelah ${waitMinutes} menit.`
            );
          }
        } catch (lockCheckErr) {
          if (lockCheckErr.statusCode === 429) throw lockCheckErr;
          // Redis error is non-fatal; counter lokal tetap dipakai.
        }
      }

      const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });

      // [DEFENSE] Cek apakah akun dihapus (soft delete)
      if (user && user.deletedAt) {
        // deepcode ignore HardcodedNonCryptoSecret: Constant-time dummy compare
        await bcrypt.compare(password || "", DUMMY_BCRYPT_HASH);
        await this._logAuthEvent(
          "LOGIN",
          user.id,
          "Login ditolak: akun telah dihapus.",
          fingerprint,
        );
        throw AuthError.InvalidCredentials("Email atau password salah.");
      }

      // 2. [DEFENSE] Mencegah User Enumeration via Timing Attack:
      // Bila user tidak ditemukan atau terdaftar via OAuth (tidak punya password), jalankan dummy bcrypt
      // agar waktu respons konstan (~100ms) dan penyerang tidak bisa mendeteksi eksistensi email.
      if (!user || !user.password) {
        // deepcode ignore HardcodedNonCryptoSecret: Constant-time dummy compare
        await bcrypt.compare(password || "", DUMMY_BCRYPT_HASH);
        if (redis) {
          try {
            const fails = await redis.incr(failKey);
            if (fails === 1) await redis.expire(failKey, ACCOUNT_LOCKOUT_WINDOW_SECONDS);
          } catch { /* non-fatal */ }
        }
        incrementLocalLoginFailures(failKey);
        if (user && !user.password) {
          await this._logAuthEvent(
            "LOGIN",
            user.id,
            "Login gagal: akun tidak memiliki password lokal.",
            fingerprint,
          );
          throw AuthError.InvalidCredentials("Email atau password salah.");
        }
        throw AuthError.InvalidCredentials("Email atau password salah.");
      }

      const isPasswordValid = await bcrypt.compare(password, user.password);
      if (!isPasswordValid) {
        if (redis) {
          try {
            const fails = await redis.incr(failKey);
            if (fails === 1) await redis.expire(failKey, ACCOUNT_LOCKOUT_WINDOW_SECONDS);
          } catch { /* non-fatal */ }
        }
        incrementLocalLoginFailures(failKey);
        await this._logAuthEvent(
          "LOGIN",
          user.id,
          "Login gagal: password salah.",
          fingerprint,
        );
        throw AuthError.InvalidCredentials("Email atau password salah.");
      }

      // Login berhasil -> reset hitungan kegagalan login
      clearLocalLoginFailures(failKey);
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

      const sessionStartedAt = Math.floor(Date.now() / 1000);
      const accessToken = this._generateAccessToken(user, sessionStartedAt, rememberMe);
      const refreshToken = this._generateRefreshToken(user, sessionStartedAt, rememberMe);

      const persistDb = await this.prisma.refreshToken.create({
        data: {
          token: hashRefreshToken(refreshToken),
          userId: user.id,
          ipAddress: fingerprint.ip || null,
          userAgent: normalizeUserAgent(fingerprint.userAgent) || null,
          expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000),
        }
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
        session: {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 900,
          ...this._buildSessionMetadata(sessionStartedAt, sessionStartedAt, rememberMe),
        },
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
      const decoded = this._verifyRefreshJwt(oldToken);
      const now = Math.floor(Date.now() / 1000);
      const sessionStartedAt = Number(decoded.session_started_at) || Number(decoded.iat) || now;
      const rememberMe = decoded.remember_me === true;

      if (now >= sessionStartedAt + SESSION_ABSOLUTE_TTL_SECONDS) {
        throw AuthError.SessionExpired("Sesi maksimum 10 jam telah berakhir. Silakan login kembali.");
      }

      const lastActivityAt = Number(decoded.iat) || now;
      if (now >= lastActivityAt + SESSION_IDLE_TTL_SECONDS) {
        throw AuthError.SessionExpired("Sesi berakhir karena tidak ada aktivitas selama 1 jam. Silakan login kembali.");
      }

      const tokenHash = hashRefreshToken(oldToken);
      const storedToken = await this._findStoredRefreshToken(tokenHash, fingerprint);

      if (storedToken.isRevoked) {
        return await this._handleRevokedRefreshToken(storedToken);
      }

      return await this._rotateRefreshToken(storedToken, tokenHash, fingerprint, {
        sessionStartedAt,
        rememberMe,
      });
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error instanceof RefreshRotationConflictError) {
        throw AuthError.InvalidToken("Refresh token sudah digunakan. Silakan login kembali.");
      }
      console.error("Refresh Error:", error.name || "UnknownError");
      throw AuthError.InvalidToken("Sesi berakhir. Silakan login kembali.");
    }
  }

  /**
   * @private
   * Verifikasi signature, expiry, issuer, dan audience refresh JWT.
   * @returns {object} decoded payload
   */
  _verifyRefreshJwt(oldToken) {
    try {
      return jwt.verify(oldToken, getRefreshTokenSecret(), jwtVerifyOptions);
    } catch (jwtError) {
      if (jwtError.name === 'TokenExpiredError') {
        throw AuthError.SessionExpired("Refresh token telah kadaluarsa. Silakan login kembali.");
      }
      throw AuthError.InvalidToken("Refresh token tidak valid.");
    }
  }

  /**
   * @private
   * Ambil refresh token row + user dari DB berdasarkan hash. Hanya user
   * aktif yang boleh melanjutkan sesi.
   */
  async _findStoredRefreshToken(tokenHash, fingerprint = {}) {
    const storedToken = await this.prisma.refreshToken.findUnique({
      where: { token: tokenHash },
      include: { user: true },
    });

    if (!storedToken || storedToken.expiresAt <= new Date()) {
      throw AuthError.InvalidToken("Refresh token tidak ditemukan. Silakan login kembali.");
    }

    if (!storedToken.user || storedToken.user.deletedAt) {
      throw AuthError.InvalidToken("Akun pengguna tidak ditemukan atau telah dinonaktifkan.");
    }

    const status = storedToken.user.userStatus;
    if (status && status !== "ACTIVE" && status !== "FREE") {
      throw AuthError.InvalidCredentials(
        `Akun Anda telah ${status === "SUSPENDED" ? "di-suspend" : "di-disable"}. Hubungi admin untuk informasi lebih lanjut.`,
      );
    }

    if (isUserAgentMismatch(storedToken.userAgent, fingerprint.userAgent)) {
      await this._revokeAllUserRefreshTokens(storedToken.userId);
      await this._revokeAllUserTokens(storedToken.userId);
      throw AuthError.InvalidToken(
        "Sesi tidak valid karena perangkat berbeda. Silakan login kembali.",
      );
    }

    return storedToken;
  }

  /**
   * @private
   * Token revoked tidak pernah diterbitkan ulang. Reuse dalam window
   * konflik dianggap request paralel dan ditolak; reuse setelah window
   * dianggap pencurian token dan seluruh sesi user dicabut.
   */
  async _handleRevokedRefreshToken(storedToken) {
    const revokedAt = storedToken.revokedAt
      ? new Date(storedToken.revokedAt).getTime()
      : 0;
    const withinConflictWindow =
      revokedAt > 0 &&
      Date.now() - revokedAt <= REFRESH_CONFLICT_WINDOW_SECONDS * 1000;

    if (!withinConflictWindow) {
      console.warn(
        `[SECURITY] Token reuse terdeteksi untuk user ${storedToken.userId}. Mencabut semua sesi.`,
      );
      await this._logAuthEvent(
        "LOGOUT",
        storedToken.userId,
        "Token reuse terdeteksi; seluruh sesi dicabut.",
      );
      await this._revokeAllUserRefreshTokens(storedToken.userId);
      await this._revokeAllUserTokens(storedToken.userId);
      throw AuthError.InvalidToken(
        "Aktivitas mencurigakan terdeteksi. Semua sesi telah dicabut untuk keamanan. Silakan login kembali.",
      );
    }

    throw AuthError.InvalidToken(
      "Refresh token sudah digunakan oleh request lain. Silakan coba lagi.",
    );
  }

  /**
   * @private
   * Rotasi token atomik. Klaim token lama dilakukan dengan kondisi
   * `isRevoked: false` di dalam transaksi, sehingga hanya satu request
   * paralel yang bisa menang.
   */
  async _rotateRefreshToken(storedToken, oldTokenHash, fingerprint, session = {}) {
    const user = storedToken.user;
    const sessionStartedAt = Number(session.sessionStartedAt) || Math.floor(Date.now() / 1000);
    const rememberMe = session.rememberMe === true;
    const issuedAt = Math.floor(Date.now() / 1000);
    const newAccessToken = this._generateAccessToken(user, sessionStartedAt, rememberMe);
    const newRefreshToken = this._generateRefreshToken(user, sessionStartedAt, rememberMe);
    const newTokenId = crypto.randomUUID();

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: {
          id: storedToken.id,
          isRevoked: false,
          expiresAt: { gt: new Date() },
        },
        data: {
          isRevoked: true,
          revokedAt: new Date(),
          replacedById: newTokenId,
        },
      });

      if (claimed.count !== 1) {
        throw new RefreshRotationConflictError();
      }

      await tx.refreshToken.create({
        data: {
          id: newTokenId,
          token: hashRefreshToken(newRefreshToken),
          userId: user.id,
          ipAddress: fingerprint.ip || null,
          userAgent: normalizeUserAgent(fingerprint.userAgent) || null,
          expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000),
        },
      });
    });

    // Redis best-effort. Kegagalan cache tidak membatalkan rotasi yang
    // sudah commit di PostgreSQL.
    await Promise.allSettled([
      this._saveRefreshTokenToRedis(newRefreshToken, user.id, fingerprint),
      this._revokeRefreshTokenHash(oldTokenHash, storedToken.userId),
    ]);

    return {
      session: {
        access_token: newAccessToken,
        refresh_token: newRefreshToken,
        expires_in: 900,
        ...this._buildSessionMetadata(sessionStartedAt, issuedAt, rememberMe),
      },
      user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
    };
  }

  async logoutUser(userId, token) {
    const decoded = token ? jwt.decode(token) : null;
    const effectiveUserId = userId || decoded?.userId || null;
    const tokenHash = token ? hashRefreshToken(token) : null;
    const where = tokenHash
      ? (effectiveUserId ? { token: tokenHash, userId: effectiveUserId } : { token: tokenHash })
      : (effectiveUserId ? { userId: effectiveUserId } : null);

    if (where) {
      // Revoke (bukan delete) agar token yang sudah logout tetap terdeteksi
      // bila dipakai ulang. Error DB sengaja tidak ditelan: controller sudah
      // membersihkan cookie, tetapi client perlu tahu revoke gagal.
      await this.prisma.refreshToken.updateMany({
        where,
        data: { isRevoked: true, revokedAt: new Date() }
      });
    }

    if (tokenHash) {
      await this._revokeRefreshTokenHash(tokenHash, effectiveUserId);
    }

    if (effectiveUserId) {
      await invalidateCache(`user:profile:${effectiveUserId}`).catch(() => {});
    }

    return { success: true, message: "Berhasil keluar dan sesi dicabut.", userId: effectiveUserId };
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
   * @param {object} [tx] - Prisma transaction client; dipakai agar pembuatan
   *   user dan token verifikasi atomik.
   * @returns {Promise<object>} Objek VerificationToken yang tersimpan
   */
  async createVerificationToken(
    userId,
    type,
    { expiresInSeconds = 900, isOtp = false } = {},
    tx = null,
  ) {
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

    const hmacToken = hashVerificationToken(tokenString, type);
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

    const persist = async (client) => {
      // Hanya token terbaru yang aktif. Ini juga mencegah token lama
      // dipakai ulang setelah permintaan baru.
      await client.verificationToken.updateMany({
        where: { userId, type, isUsed: false },
        data: { isUsed: true },
      });

      return client.verificationToken.create({
        data: {
          id: crypto.randomUUID(),
          userId,
          token: hmacToken,
          type,
          expiresAt,
          isUsed: false,
        },
      });
    };

    const verificationToken = tx
      ? await persist(tx)
      : await this.prisma.$transaction(persist);

    return { ...verificationToken, token: tokenString }; // Kembalikan token mentah untuk dikirim ke user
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
    if (!tokenString || !expectedType) {
      throw AuthError.InvalidToken("Token verifikasi dan tipenya tidak boleh kosong.");
    }

    const hmacToken = hashVerificationToken(tokenString, expectedType);

    // Atomic update dengan single condition untuk memastikan single-use
    const updateResult = await this.prisma.verificationToken.updateMany({
      where: {
        token: hmacToken,
        type: expectedType,
        isUsed: false,
        expiresAt: { gt: new Date() }
      },
      data: { isUsed: true },
    });

    if (updateResult.count !== 1) {
      throw AuthError.InvalidToken("Token verifikasi tidak valid, sudah digunakan, atau telah kedaluwarsa. Silakan ajukan permintaan baru.");
    }

    // Ambil user dari database karena updateMany tidak return relasi
    const record = await this.prisma.verificationToken.findFirst({
      where: { token: hmacToken, type: expectedType, isUsed: true },
      include: { user: true },
    });

    if (!record || !record.user || record.user.deletedAt) {
      throw AuthError.InvalidCredentials("Akun pengguna terkait telah dinonaktifkan atau dihapus.");
    }

    if (record.user.userStatus && record.user.userStatus !== "ACTIVE" && record.user.userStatus !== "FREE") {
      throw AuthError.InvalidCredentials(
        `Akun pengguna terkait telah ${record.user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}.`
      );
    }

    return { token: record, user: record.user };
  }

  /**
   * Mengirim ulang email verifikasi. Respons selalu generik agar tidak
   * membocorkan status email. Token lama otomatis diinvalidasi oleh
   * createVerificationToken.
   */
  async resendVerificationEmail(email) {
    const genericMessage =
      "Jika email tersebut terdaftar dan belum diverifikasi, tautan verifikasi baru telah dikirim.";
    const normalizedEmail = normalizeEmail(email);

    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (
      !user ||
      user.deletedAt ||
      user.isVerified ||
      (user.userStatus && user.userStatus !== "ACTIVE" && user.userStatus !== "FREE")
    ) {
      return { message: genericMessage };
    }

    const dbToken = await this.createVerificationToken(
      user.id,
      "EMAIL_VERIFICATION",
      { expiresInSeconds: 24 * 3600 },
    );

    const verifyBaseUrl = process.env.VERIFY_EMAIL_URL || "http://localhost:5173/verify-email";
    const verifyUrl = `${verifyBaseUrl.replace(/#.*$/, "")}#token=${dbToken.token}`;

    let emailSent = false;
    if (this.emailService) {
      const result = await this.emailService.sendVerificationEmail(
        normalizedEmail,
        verifyUrl,
        user.name,
      );
      emailSent = Boolean(result);
    }

    if (!emailSent) {
      console.warn("[AUTH] Gagal mengirim ulang email verifikasi.");
    }

    return { message: genericMessage };
  }

  async forgotPassword(email) {
    const normalizedEmail = normalizeEmail(email);
    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (!user || user.deletedAt) {
      return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim." };
    }

    // Buat database-backed VerificationToken anti-replay (berlaku 15 menit)
    const dbToken = await this.createVerificationToken(user.id, "PASSWORD_RESET", { expiresInSeconds: 900 });

    // Kirim email reset password via EmailService
    const resetBaseUrl = process.env.RESET_PASSWORD_URL || "http://localhost:5173/reset-password";
    const resetUrl = `${resetBaseUrl.replace(/#.*$/, "")}#token=${dbToken.token}`;

    let emailSent = false;
    if (this.emailService) {
      const result = await this.emailService.sendResetPasswordEmail(normalizedEmail, resetUrl, user.name);
      emailSent = Boolean(result);
    }

    if (!emailSent) {
      console.warn("[AUTH] Layanan pengiriman email tidak aktif atau gagal mengirimkan email reset password.");
    }

    return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim." };
  }

  async resetPassword(token, newPassword) {
    try {
      const consumed = await this.verifyAndConsumeToken(token, "PASSWORD_RESET");
      const user = consumed.user;

      if (user.password) {
        const isSamePassword = await bcrypt.compare(newPassword, user.password);
        if (isSamePassword) {
          throw AuthError.PasswordTooWeak("Password baru tidak boleh sama dengan password lama. Silakan gunakan password yang berbeda.");
        }
      }

      const hashedPassword = await bcrypt.hash(newPassword, BCRYPT_COST);

      // Password dan pencabutan seluruh refresh token harus commit bersama.
      // Access token lama hanya hidup maksimal 15 menit dan cache profil
      // diinvalidasi agar perubahan status langsung terbaca.
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: { password: hashedPassword },
        });
        await this._revokeAllUserRefreshTokens(user.id, tx);
      });

      await this._revokeAllUserTokens(user.id);
      await invalidateCache(`user:profile:${user.id}`).catch(() => {});

      return { message: "Kata sandi Anda berhasil diperbarui. Silakan login kembali dengan kata sandi baru.", userId: user.id };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      console.error("[AUTH] Reset password gagal:", error.name || "UnknownError");
      throw AuthError.InvalidToken("Link reset kata sandi tidak valid atau sudah kedaluwarsa.");
    }
  }

  async verifyEmail(token) {
    try {
      let user;

      // 1. Konsumsi token sebagai VerificationToken (HMAC Anti-Replay)
      // Fallback JWT legacy telah dihapus seutuhnya.
      const consumed = await this.verifyAndConsumeToken(token, "EMAIL_VERIFICATION");
      user = consumed.user;

      if (user.isVerified) {
        return { message: "Email sudah terverifikasi sebelumnya." };
      }

      await this.prisma.user.update({
        where: { id: user.id },
        data: { isVerified: true },
      });

      return { message: "Email berhasil diverifikasi. Anda sekarang dapat login.", userId: user.id };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      console.error("[AUTH] Verifikasi email gagal:", error.name || "UnknownError");
      throw AuthError.InvalidToken("Link verifikasi email tidak valid atau sudah kedaluwarsa.");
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

    const email = normalizeEmail(googleProfile.email);
    const googleId = String(googleProfile.googleId);
    const name = googleProfile.name?.trim() || email.split("@")[0];
    const picture = googleProfile.picture || null;

    try {
      // 1. Cari user berdasarkan googleId dan email secara paralel (findUnique agar tidak ter-bypass soft delete)
      const [userByGoogleId, userByEmail] = await Promise.all([
        this.prisma.user.findUnique({ where: { googleId } }),
        this.prisma.user.findUnique({ where: { email } }),
      ]);

      // 2. Deteksi Collision Eksplisit
      if (userByGoogleId && userByEmail && userByGoogleId.id !== userByEmail.id) {
        throw AuthError.InvalidCredentials("Konflik identitas akun Google.");
      }

      if (userByEmail?.googleId && userByEmail.googleId !== googleId) {
        throw AuthError.InvalidCredentials("Email sudah terikat pada akun Google lain.");
      }

      let user = userByGoogleId || userByEmail;

      // 3. Jika user ditemukan, periksa apakah akun non-aktif / di-soft delete / di-suspend
      if (user) {
        if (user.deletedAt) {
          throw AuthError.InvalidCredentials("Akun ini telah dinonaktifkan atau dihapus. Silakan hubungi admin.");
        }

        if (user.userStatus && user.userStatus !== "ACTIVE" && user.userStatus !== "FREE") {
          throw AuthError.InvalidCredentials(
            `Akun Anda telah ${user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}. Hubungi admin untuk informasi lebih lanjut.`
          );
        }

        // [K-03] Jangan pernah auto-link akun lokal yang belum terverifikasi.
        // Penyerang bisa mendaftarkan email korban lebih dulu, lalu login
        // Google korban akan mengaktifkan password milik penyerang.
        //
        // Password lokal yang sudah terlanjur dipasang dinonaktifkan agar
        // tidak bisa dipakai setelah email diverifikasi. Akun tetap tidak
        // di-link pada percobaan ini; pengguna harus memverifikasi email
        // lalu login Google lagi.
        if (!user.isVerified) {
          if (user.password) {
            await this.prisma.user.update({
              where: { id: user.id },
              data: { password: null },
            });
          }
          await this._revokeAllUserRefreshTokens(user.id);
          await this._revokeAllUserTokens(user.id);
          await invalidateCache(`user:profile:${user.id}`).catch(() => {});
          await this._logAuthEvent(
            "LOGIN_GOOGLE",
            user.id,
            "Login Google ditolak: akun lokal belum terverifikasi; password lokal dinonaktifkan.",
            fingerprint,
          );
          throw AuthError.EmailNotVerified(
            "Akun dengan email ini belum diverifikasi. Verifikasi email terlebih dahulu sebelum menghubungkan akun Google.",
          );
        }

        // [K-03] Linking ke akun lokal yang sudah terverifikasi hanya boleh
        // terjadi setelah password lokal dihapus dan sesi lama dicabut.
        // Dengan begitu password yang mungkin dipasang pihak lain tidak
        // lagi berlaku setelah akun terhubung ke Google.
        const linkedLocalAccount = !user.googleId;
        const updateData = {
          googleId,
          authProvider: user.authProvider === "local" ? "google" : user.authProvider,
          isVerified: true,
          lastLoginAt: new Date(),
          ...(picture && !user.profilePictureUrl ? { profilePictureUrl: picture } : {}),
        };
        if (linkedLocalAccount && user.password) {
          updateData.password = null;
        }

        user = await this.prisma.user.update({
          where: { id: user.id },
          data: updateData,
        });

        if (linkedLocalAccount) {
          await this._revokeAllUserRefreshTokens(user.id);
          await this._revokeAllUserTokens(user.id);
          await invalidateCache(`user:profile:${user.id}`).catch(() => {});
        }

        await this._logAuthEvent(
          "LOGIN_GOOGLE",
          user.id,
          linkedLocalAccount
            ? "Akun Google ditautkan; password lokal dihapus dan sesi lama dicabut."
            : "Login Google berhasil.",
          fingerprint,
        );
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
      const sessionStartedAt = Math.floor(Date.now() / 1000);
      const accessToken = this._generateAccessToken(user, sessionStartedAt, false);
      const refreshToken = this._generateRefreshToken(user, sessionStartedAt, false);

      const persistDb = this.prisma.refreshToken.create({
        data: {
          token: hashRefreshToken(refreshToken),
          userId: user.id,
          ipAddress: fingerprint?.ip || null,
          userAgent: normalizeUserAgent(fingerprint?.userAgent) || null,
          expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000),
        },
      });

      const persistRedis = this._saveRefreshTokenToRedis(refreshToken, user.id, fingerprint);

      await Promise.all([persistDb, persistRedis]);

      return {
        session: {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 900,
          ...this._buildSessionMetadata(sessionStartedAt, sessionStartedAt, false),
        },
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
}

export default PrismaAuthRepository;
