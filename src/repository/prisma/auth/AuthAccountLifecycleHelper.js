import bcrypt from "bcrypt";
import crypto from "node:crypto";
import AuthError from "../../../errors/AuthError.js";
import CommonError from "../../../errors/CommonError.js";
import { normalizeEmail } from "../../../utils/emailHelper.js";
import { invalidate as invalidateCache } from "../../../lib/cache.js";
import {
  hashRefreshToken,
  normalizeUserAgent,
} from "../../../utils/refreshTokenHelper.js";
import logger from "../../../utils/logger.js";
import { hashVerificationToken } from "./authSecretValidator.js";
import { REFRESH_TOKEN_TTL_SECONDS } from "./AuthTokenManager.js";

const BCRYPT_COST = 12;

/**
 * Helper siklus hidup akun (verifikasi email, reset password, Google OAuth SSO).
 * Menerima `repoFacade` sehingga seluruh pemanggilan token/revocation tetap
 * melewati instance `PrismaAuthRepository` (mempertahankan kontrak mock/spy test).
 */
export class AuthAccountLifecycleHelper {
  constructor(repoFacade) {
    this.repo = repoFacade;
  }

  get prisma() {
    return this.repo.prisma;
  }

  get emailService() {
    return this.repo.emailService;
  }

  async createVerificationToken(
    userId,
    type,
    { expiresInSeconds = 900, isOtp = false } = {},
    tx = null,
  ) {
    if (!userId || !type) {
      throw CommonError.BadRequest("userId dan type wajib disediakan untuk membuat VerificationToken.");
    }

    let tokenString;
    if (isOtp || type === "OTP_WHATSAPP") {
      tokenString = String(crypto.randomInt(100000, 999999));
    } else {
      tokenString = crypto.randomBytes(32).toString("hex");
    }

    const hmacToken = hashVerificationToken(tokenString, type);
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

    const persist = async (client) => {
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

    return { ...verificationToken, token: tokenString };
  }

  async verifyAndConsumeToken(tokenString, expectedType = null) {
    if (!tokenString || !expectedType) {
      throw AuthError.InvalidToken("Token verifikasi dan tipenya tidak boleh kosong.");
    }

    const hmacToken = hashVerificationToken(tokenString, expectedType);

    const updateResult = await this.prisma.verificationToken.updateMany({
      where: {
        token: hmacToken,
        type: expectedType,
        isUsed: false,
        expiresAt: { gt: new Date() },
      },
      data: { isUsed: true },
    });

    if (updateResult.count !== 1) {
      throw AuthError.InvalidToken("Token verifikasi tidak valid, sudah digunakan, atau telah kedaluwarsa. Silakan ajukan permintaan baru.");
    }

    const record = await this.prisma.verificationToken.findFirst({
      where: { token: hmacToken, type: expectedType, isUsed: true },
      include: { user: true },
    });

    if (!record || !record.user || record.user.deletedAt) {
      throw AuthError.InvalidCredentials("Akun pengguna terkait telah dinonaktifkan atau dihapus.");
    }

    if (record.user.userStatus && record.user.userStatus !== "ACTIVE" && record.user.userStatus !== "FREE") {
      throw AuthError.InvalidCredentials(
        `Akun pengguna terkait telah ${record.user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}.`,
      );
    }

    return { token: record, user: record.user };
  }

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

    const dbToken = await this.repo.createVerificationToken(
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
      logger.warn("[AUTH] Gagal mengirim ulang email verifikasi.");
    }

    return { message: genericMessage };
  }

  async forgotPassword(email) {
    const normalizedEmail = normalizeEmail(email);
    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (!user || user.deletedAt) {
      return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim." };
    }

    const dbToken = await this.repo.createVerificationToken(user.id, "PASSWORD_RESET", { expiresInSeconds: 900 });

    const resetBaseUrl = process.env.RESET_PASSWORD_URL || "http://localhost:5173/reset-password";
    const resetUrl = `${resetBaseUrl.replace(/#.*$/, "")}#token=${dbToken.token}`;

    let emailSent = false;
    if (this.emailService) {
      const result = await this.emailService.sendResetPasswordEmail(normalizedEmail, resetUrl, user.name);
      emailSent = Boolean(result);
    }

    if (!emailSent) {
      logger.warn("[AUTH] Layanan pengiriman email tidak aktif atau gagal mengirimkan email reset password.");
    }

    return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim." };
  }

  async resetPassword(token, newPassword) {
    try {
      const consumed = await this.repo.verifyAndConsumeToken(token, "PASSWORD_RESET");
      const user = consumed.user;

      if (user.password) {
        const isSamePassword = await bcrypt.compare(newPassword, user.password);
        if (isSamePassword) {
          throw AuthError.PasswordTooWeak("Password baru tidak boleh sama dengan password lama. Silakan gunakan password yang berbeda.");
        }
      }

      const hashedPassword = await bcrypt.hash(newPassword, BCRYPT_COST);

      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: { password: hashedPassword },
        });
        await this.repo._revokeAllUserRefreshTokens(user.id, tx);
      });

      await this.repo._revokeAllUserTokens(user.id);
      await invalidateCache(`user:profile:${user.id}`).catch(() => {});

      return { message: "Kata sandi Anda berhasil diperbarui. Silakan login kembali dengan kata sandi baru.", userId: user.id };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      logger.error(`[AUTH] Reset password gagal: ${error.name || "UnknownError"}`);
      throw AuthError.InvalidToken("Link reset kata sandi tidak valid atau sudah kedaluwarsa.");
    }
  }

  async verifyEmail(token) {
    try {
      const consumed = await this.repo.verifyAndConsumeToken(token, "EMAIL_VERIFICATION");
      const user = consumed.user;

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
      logger.error(`[AUTH] Verifikasi email gagal: ${error.name || "UnknownError"}`);
      throw AuthError.InvalidToken("Link verifikasi email tidak valid atau sudah kedaluwarsa.");
    }
  }

  async handleGoogleAuth(googleProfile, fingerprint = {}) {
    if (!googleProfile || !googleProfile.googleId || !googleProfile.email) {
      throw AuthError.InvalidCredentials("Data profil Google tidak valid atau tidak lengkap.");
    }

    const email = normalizeEmail(googleProfile.email);
    const googleId = String(googleProfile.googleId);
    const name = googleProfile.name?.trim() || email.split("@")[0];
    const picture = googleProfile.picture || null;

    try {
      const [userByGoogleId, userByEmail] = await Promise.all([
        this.prisma.user.findUnique({ where: { googleId } }),
        this.prisma.user.findUnique({ where: { email } }),
      ]);

      if (userByGoogleId && userByEmail && userByGoogleId.id !== userByEmail.id) {
        throw AuthError.InvalidCredentials("Konflik identitas akun Google.");
      }

      if (userByEmail?.googleId && userByEmail.googleId !== googleId) {
        throw AuthError.InvalidCredentials("Email sudah terikat pada akun Google lain.");
      }

      let user = userByGoogleId || userByEmail;

      if (user) {
        if (user.deletedAt) {
          throw AuthError.InvalidCredentials("Akun ini telah dinonaktifkan atau dihapus. Silakan hubungi admin.");
        }

        if (user.userStatus && user.userStatus !== "ACTIVE" && user.userStatus !== "FREE") {
          throw AuthError.InvalidCredentials(
            `Akun Anda telah ${user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}. Hubungi admin untuk informasi lebih lanjut.`,
          );
        }

        // [K-03] Jangan auto-link akun lokal yang belum terverifikasi.
        if (!user.isVerified) {
          if (user.password) {
            await this.prisma.user.update({
              where: { id: user.id },
              data: { password: null },
            });
          }
          await this.repo._revokeAllUserRefreshTokens(user.id);
          await this.repo._revokeAllUserTokens(user.id);
          await invalidateCache(`user:profile:${user.id}`).catch(() => {});
          await this.repo._logAuthEvent(
            "LOGIN_GOOGLE",
            user.id,
            "Login Google ditolak: akun lokal belum terverifikasi; password lokal dinonaktifkan.",
            fingerprint,
          );
          throw AuthError.EmailNotVerified(
            "Akun dengan email ini belum diverifikasi. Verifikasi email terlebih dahulu sebelum menghubungkan akun Google.",
          );
        }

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
          await this.repo._revokeAllUserRefreshTokens(user.id);
          await this.repo._revokeAllUserTokens(user.id);
          await invalidateCache(`user:profile:${user.id}`).catch(() => {});
        }

        await this.repo._logAuthEvent(
          "LOGIN_GOOGLE",
          user.id,
          linkedLocalAccount
            ? "Akun Google ditautkan; password lokal dihapus dan sesi lama dicabut."
            : "Login Google berhasil.",
          fingerprint,
        );
      } else {
        user = await this.prisma.user.create({
          data: {
            id: crypto.randomUUID(),
            email,
            name,
            password: null,
            googleId,
            authProvider: "google",
            profilePictureUrl: picture,
            isVerified: true,
            userStatus: "ACTIVE",
            lastLoginAt: new Date(),
          },
        });
      }

      const sessionStartedAt = Math.floor(Date.now() / 1000);
      const accessToken = this.repo._generateAccessToken(user, sessionStartedAt, false);
      const refreshToken = this.repo._generateRefreshToken(user, sessionStartedAt, false);

      const persistDb = this.prisma.refreshToken.create({
        data: {
          token: hashRefreshToken(refreshToken),
          userId: user.id,
          ipAddress: fingerprint?.ip || null,
          userAgent: normalizeUserAgent(fingerprint?.userAgent) || null,
          expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000),
        },
      });

      const persistRedis = this.repo._saveRefreshTokenToRedis(refreshToken, user.id, fingerprint);

      await Promise.all([persistDb, persistRedis]);

      return {
        session: {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 900,
          ...this.repo._buildSessionMetadata(sessionStartedAt, sessionStartedAt, false),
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
