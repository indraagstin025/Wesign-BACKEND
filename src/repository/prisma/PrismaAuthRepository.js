import AuthRepository from "../interface/AuthRepository.js";
import AuthError from "../../errors/AuthError.js";
import CommonError from "../../errors/CommonError.js";
import bcrypt from "bcrypt";
import crypto from "node:crypto";
import { normalizeEmail } from "../../utils/emailHelper.js";
import { getRedisClient } from "../../config/redisClient.js";
import {
  hashRefreshToken,
  normalizeUserAgent,
} from "../../utils/refreshTokenHelper.js";
import logger from "../../utils/logger.js";
import { validateAuthSecrets } from "./auth/authSecretValidator.js";
import { AuthTokenManager, REFRESH_TOKEN_TTL_SECONDS } from "./auth/AuthTokenManager.js";
import { AuthAccountLifecycleHelper } from "./auth/AuthAccountLifecycleHelper.js";

validateAuthSecrets();
export { validateAuthSecrets };

const BCRYPT_COST = 12;
const DUMMY_BCRYPT_HASH =
  process.env.DUMMY_BCRYPT_HASH ||
  bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), BCRYPT_COST);
const MAX_LOGIN_ATTEMPTS_PER_ACCOUNT = 5;
const ACCOUNT_LOCKOUT_WINDOW_SECONDS = 15 * 60;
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

    this.tokenManager = new AuthTokenManager({
      prisma: prismaClient,
      logAuthEvent: (action, userId, description, fingerprint) =>
        this._logAuthEvent(action, userId, description, fingerprint),
    });
    this.lifecycleHelper = new AuthAccountLifecycleHelper(this);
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
      logger.warn(`[AUTH AUDIT] Gagal mencatat ${action}: ${error.message}`);
    }
  }

  // --- DELEGASI TOKEN & SESSION (menjaga kompatibilitas interface & spy test) ---
  _generateAccessToken(user, sessionStartedAt, rememberMe) {
    return this.tokenManager.generateAccessToken(user, sessionStartedAt, rememberMe);
  }

  _generateRefreshToken(user, sessionStartedAt, rememberMe) {
    return this.tokenManager.generateRefreshToken(user, sessionStartedAt, rememberMe);
  }

  _buildSessionMetadata(sessionStartedAt, tokenIssuedAt, rememberMe) {
    return this.tokenManager.buildSessionMetadata(sessionStartedAt, tokenIssuedAt, rememberMe);
  }

  async _saveRefreshTokenToRedis(token, userId, fingerprint = {}) {
    return this.tokenManager.saveRefreshTokenToRedis(token, userId, fingerprint);
  }

  async _revokeRefreshTokenHash(tokenHash, userId) {
    return this.tokenManager.revokeRefreshTokenHash(tokenHash, userId);
  }

  async _revokeAllUserTokens(userId) {
    return this.tokenManager.revokeAllUserTokens(userId);
  }

  async _revokeAllUserRefreshTokens(userId, tx = this.prisma) {
    return this.tokenManager.revokeAllUserRefreshTokens(userId, tx);
  }

  async refreshToken(oldToken, fingerprint = {}) {
    return this.tokenManager.refreshToken(oldToken, fingerprint);
  }

  async logoutUser(userId, token) {
    return this.tokenManager.logoutUser(userId, token);
  }

  // --- REGISTRASI & LOGIN LOKAL ---

  async registerUser(email, password, additionalData) {
    const normalizedEmail = normalizeEmail(email);
    try {
      const existingUser = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
      if (existingUser) {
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
      const verifyUrl = `${verifyBaseUrl.replace(/#.*$/, "")}#token=${dbVerifyToken.token}`;

      let emailSent = false;
      if (this.emailService) {
        const result = await this.emailService.sendVerificationEmail(normalizedEmail, verifyUrl, newUser.name);
        emailSent = Boolean(result);
      }

      if (!emailSent) {
        logger.warn("[AUTH] Layanan pengiriman email tidak aktif atau gagal mengirimkan email verifikasi.");
      }

      return { ...newUser, created: true };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error.code === "P2002") {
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

      await this._assertNotLockedOut(normalizedEmail, failKey, redis, fingerprint);

      const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });

      if (user && user.deletedAt) {
        await bcrypt.compare(password || "", DUMMY_BCRYPT_HASH);
        await this._logAuthEvent("LOGIN", user.id, "Login ditolak: akun telah dihapus.", fingerprint);
        throw AuthError.InvalidCredentials("Email atau password salah.");
      }

      if (!user || !user.password) {
        await bcrypt.compare(password || "", DUMMY_BCRYPT_HASH);
        await this._recordLoginFailure(redis, failKey);
        if (user && !user.password) {
          await this._logAuthEvent("LOGIN", user.id, "Login gagal: akun tidak memiliki password lokal.", fingerprint);
        }
        throw AuthError.InvalidCredentials("Email atau password salah.");
      }

      const isPasswordValid = await bcrypt.compare(password, user.password);
      if (!isPasswordValid) {
        await this._recordLoginFailure(redis, failKey);
        await this._logAuthEvent("LOGIN", user.id, "Login gagal: password salah.", fingerprint);
        throw AuthError.InvalidCredentials("Email atau password salah.");
      }

      clearLocalLoginFailures(failKey);
      if (redis) {
        try {
          await redis.del(failKey);
        } catch { /* non-fatal */ }
      }

      if (user.userStatus && user.userStatus !== "ACTIVE" && user.userStatus !== "FREE") {
        throw AuthError.InvalidCredentials(
          `Akun Anda telah ${user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}. Hubungi admin untuk informasi lebih lanjut.`,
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
        },
      });

      const persistRedis = this._saveRefreshTokenToRedis(refreshToken, user.id, fingerprint);

      const updateLastLogin = this.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      }).catch((err) => {
        logger.warn(`[AUTH] Gagal update lastLoginAt: ${err.message}`);
      });

      await Promise.all([persistDb, persistRedis, updateLastLogin]);

      return {
        session: {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 900,
          ...this._buildSessionMetadata(sessionStartedAt, sessionStartedAt, rememberMe),
        },
        user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin },
      };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error.code === "P1001" || error.name === "PrismaClientInitializationError") {
        throw error;
      }
      throw CommonError.InternalServerError("Terjadi kesalahan pada server saat mencoba masuk.");
    }
  }

  async _assertNotLockedOut(normalizedEmail, failKey, redis, fingerprint) {
    const localFailure = localLoginFailures.get(failKey);
    if (getLocalLoginFailures(failKey) >= MAX_LOGIN_ATTEMPTS_PER_ACCOUNT) {
      const remainingMs = localFailure ? localFailure.expiresAt - Date.now() : 0;
      const waitMinutes = Math.max(1, Math.ceil(remainingMs / 60000));
      const lockedUser = await this.prisma.user
        .findUnique({ where: { email: normalizedEmail }, select: { id: true } })
        .catch(() => null);
      await this._logAuthEvent("LOGIN", lockedUser?.id, "Login ditolak karena akun terkunci sementara.", fingerprint);
      throw AuthError.AccountLocked(
        `Terlalu banyak percobaan login. Silakan coba lagi setelah ${waitMinutes} menit.`,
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
          await this._logAuthEvent("LOGIN", lockedUser?.id, "Login ditolak karena akun terkunci sementara.", fingerprint);
          throw AuthError.AccountLocked(
            `Terlalu banyak percobaan login. Silakan coba lagi setelah ${waitMinutes} menit.`,
          );
        }
      } catch (lockCheckErr) {
        if (lockCheckErr.statusCode === 429) throw lockCheckErr;
      }
    }
  }

  async _recordLoginFailure(redis, failKey) {
    if (redis) {
      try {
        const fails = await redis.incr(failKey);
        if (fails === 1) await redis.expire(failKey, ACCOUNT_LOCKOUT_WINDOW_SECONDS);
      } catch { /* non-fatal */ }
    }
    incrementLocalLoginFailures(failKey);
  }

  // --- DELEGASI VERIFICATION, PASSWORD RESET, & GOOGLE OAUTH ---

  async createVerificationToken(userId, type, options, tx) {
    return this.lifecycleHelper.createVerificationToken(userId, type, options, tx);
  }

  async verifyAndConsumeToken(tokenString, expectedType) {
    return this.lifecycleHelper.verifyAndConsumeToken(tokenString, expectedType);
  }

  async resendVerificationEmail(email) {
    return this.lifecycleHelper.resendVerificationEmail(email);
  }

  async forgotPassword(email) {
    return this.lifecycleHelper.forgotPassword(email);
  }

  async resetPassword(token, newPassword) {
    return this.lifecycleHelper.resetPassword(token, newPassword);
  }

  async verifyEmail(token) {
    return this.lifecycleHelper.verifyEmail(token);
  }

  async handleGoogleAuth(googleProfile, fingerprint = {}) {
    return this.lifecycleHelper.handleGoogleAuth(googleProfile, fingerprint);
  }
}

export default PrismaAuthRepository;
