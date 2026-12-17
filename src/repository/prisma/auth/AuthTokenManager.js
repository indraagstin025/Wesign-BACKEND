import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import AuthError from "../../../errors/AuthError.js";
import { getRedisClient } from "../../../config/redisClient.js";
import { invalidate as invalidateCache } from "../../../lib/cache.js";
import {
  SESSION_ABSOLUTE_TTL_SECONDS,
  SESSION_IDLE_TTL_SECONDS,
} from "../../../utils/authCookieHelper.js";
import {
  ACCESS_TOKEN_EXPIRES_IN,
  REFRESH_TOKEN_EXPIRES_IN,
  jwtSignOptions,
  jwtVerifyOptions,
} from "../../../config/authJwt.js";
import {
  hashRefreshToken,
  isUserAgentMismatch,
  normalizeUserAgent,
} from "../../../utils/refreshTokenHelper.js";
import logger from "../../../utils/logger.js";
import {
  getAccessTokenSecret,
  getRefreshTokenSecret,
  RefreshRotationConflictError,
} from "./authSecretValidator.js";

export const REDIS_RT_PREFIX = "rt:";
export const REDIS_RT_USER_SET = "rt_user:";
export const REDIS_RT_REVOKED_PREFIX = "rt_revoked:";
export const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
export const REVOKED_TOKEN_TTL_SECONDS = 8 * 24 * 60 * 60;
const REFRESH_CONFLICT_WINDOW_SECONDS = 15;

export class AuthTokenManager {
  constructor({ prisma, logAuthEvent }) {
    this.prisma = prisma;
    this.logAuthEvent = logAuthEvent;
  }

  generateAccessToken(user, sessionStartedAt = Math.floor(Date.now() / 1000), rememberMe = false) {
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

  generateRefreshToken(user, sessionStartedAt = Math.floor(Date.now() / 1000), rememberMe = false) {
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

  buildSessionMetadata(sessionStartedAt, tokenIssuedAt, rememberMe) {
    return {
      session_expires_at: (sessionStartedAt + SESSION_ABSOLUTE_TTL_SECONDS) * 1000,
      idle_expires_at: (tokenIssuedAt + SESSION_IDLE_TTL_SECONDS) * 1000,
      server_time: Date.now(),
      remember_me: Boolean(rememberMe),
    };
  }

  async saveRefreshTokenToRedis(token, userId, fingerprint = {}) {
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
      logger.warn(`[AUTH] Gagal menulis refresh token ke Redis: ${error.message}`);
      return false;
    }
  }

  async revokeRefreshTokenHash(tokenHash, userId) {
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
      logger.warn(`[AUTH] Gagal mencabut refresh token di Redis: ${error.message}`);
      return false;
    }
  }

  async revokeAllUserTokens(userId) {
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
      logger.warn(`[AUTH] Gagal mencabut semua refresh token di Redis: ${error.message}`);
      return false;
    }
  }

  async revokeAllUserRefreshTokens(userId, tx = this.prisma) {
    return tx.refreshToken.updateMany({
      where: { userId, isRevoked: false },
      data: { isRevoked: true, revokedAt: new Date() },
    });
  }

  verifyRefreshJwt(oldToken) {
    try {
      return jwt.verify(oldToken, getRefreshTokenSecret(), jwtVerifyOptions);
    } catch (jwtError) {
      if (jwtError.name === "TokenExpiredError") {
        throw AuthError.SessionExpired("Refresh token telah kadaluarsa. Silakan login kembali.");
      }
      throw AuthError.InvalidToken("Refresh token tidak valid.");
    }
  }

  async refreshToken(oldToken, fingerprint = {}) {
    try {
      const decoded = this.verifyRefreshJwt(oldToken);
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
      const storedToken = await this.findStoredRefreshToken(tokenHash, fingerprint);

      if (storedToken.isRevoked) {
        return await this.handleRevokedRefreshToken(storedToken);
      }

      return await this.rotateRefreshToken(storedToken, tokenHash, fingerprint, {
        sessionStartedAt,
        rememberMe,
      });
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error instanceof RefreshRotationConflictError) {
        throw AuthError.InvalidToken("Refresh token sudah digunakan. Silakan login kembali.");
      }
      logger.error(`[AUTH] Refresh Error: ${error.name || "UnknownError"}`);
      throw AuthError.InvalidToken("Sesi berakhir. Silakan login kembali.");
    }
  }

  async findStoredRefreshToken(tokenHash, fingerprint = {}) {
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
      await this.revokeAllUserRefreshTokens(storedToken.userId);
      await this.revokeAllUserTokens(storedToken.userId);
      throw AuthError.InvalidToken(
        "Sesi tidak valid karena perangkat berbeda. Silakan login kembali.",
      );
    }

    return storedToken;
  }

  async handleRevokedRefreshToken(storedToken) {
    const revokedAt = storedToken.revokedAt
      ? new Date(storedToken.revokedAt).getTime()
      : 0;
    const withinConflictWindow =
      revokedAt > 0 &&
      Date.now() - revokedAt <= REFRESH_CONFLICT_WINDOW_SECONDS * 1000;

    if (!withinConflictWindow) {
      logger.warn(
        `[SECURITY] Token reuse terdeteksi untuk user ${storedToken.userId}. Mencabut semua sesi.`,
      );
      await this.logAuthEvent(
        "LOGOUT",
        storedToken.userId,
        "Token reuse terdeteksi; seluruh sesi dicabut.",
      );
      await this.revokeAllUserRefreshTokens(storedToken.userId);
      await this.revokeAllUserTokens(storedToken.userId);
      throw AuthError.InvalidToken(
        "Aktivitas mencurigakan terdeteksi. Semua sesi telah dicabut untuk keamanan. Silakan login kembali.",
      );
    }

    throw AuthError.InvalidToken(
      "Refresh token sudah digunakan oleh request lain. Silakan coba lagi.",
    );
  }

  async rotateRefreshToken(storedToken, oldTokenHash, fingerprint, session = {}) {
    const user = storedToken.user;
    const sessionStartedAt = Number(session.sessionStartedAt) || Math.floor(Date.now() / 1000);
    const rememberMe = session.rememberMe === true;
    const issuedAt = Math.floor(Date.now() / 1000);
    const newAccessToken = this.generateAccessToken(user, sessionStartedAt, rememberMe);
    const newRefreshToken = this.generateRefreshToken(user, sessionStartedAt, rememberMe);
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

    await Promise.allSettled([
      this.saveRefreshTokenToRedis(newRefreshToken, user.id, fingerprint),
      this.revokeRefreshTokenHash(oldTokenHash, storedToken.userId),
    ]);

    return {
      session: {
        access_token: newAccessToken,
        refresh_token: newRefreshToken,
        expires_in: 900,
        ...this.buildSessionMetadata(sessionStartedAt, issuedAt, rememberMe),
      },
      user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin },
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
      await this.prisma.refreshToken.updateMany({
        where,
        data: { isRevoked: true, revokedAt: new Date() },
      });
    }

    if (tokenHash) {
      await this.revokeRefreshTokenHash(tokenHash, effectiveUserId);
    }

    if (effectiveUserId) {
      await invalidateCache(`user:profile:${effectiveUserId}`).catch(() => {});
    }

    return { success: true, message: "Berhasil keluar dan sesi dicabut.", userId: effectiveUserId };
  }
}
