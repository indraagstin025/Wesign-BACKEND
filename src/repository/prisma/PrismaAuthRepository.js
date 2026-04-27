import AuthRepository from "../interface/AuthRepository.js";
import AuthError from "../../errors/AuthError.js";
import CommonError from "../../errors/CommonError.js";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { getRedisClient } from "../../config/redisClient.js";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;
const REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET;

if (!ACCESS_TOKEN_SECRET || !REFRESH_TOKEN_SECRET) {
  throw new Error("ACCESS_TOKEN_SECRET dan REFRESH_TOKEN_SECRET harus didefinisikan di environment variables.");
}

// ✅ Redis Key Prefixes & TTL Constants
const REDIS_RT_PREFIX = "rt:";              // rt:<token_string>
const REDIS_RT_USER_SET = "rt_user:";       // rt_user:<userId> → Set of active tokens
const REDIS_RT_REVOKED_PREFIX = "rt_revoked:"; // rt_revoked:<token_string> → Token Reuse Detection
const REFRESH_TOKEN_TTL = 7 * 24 * 60 * 60; // 7 Hari dalam detik (604800)
const REVOKED_TOKEN_TTL = 8 * 24 * 60 * 60; // 8 Hari (sedikit lebih lama untuk detection window)

class PrismaAuthRepository extends AuthRepository {
  /**
   * @param {import("@prisma/client").PrismaClient} prismaClient
   */
  constructor(prismaClient) {
    super();
    if (!prismaClient) {
      throw CommonError.InternalServerError("PrismaClient harus disediakan.");
    }
    this.prisma = prismaClient;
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

    await redis.setEx(`${REDIS_RT_PREFIX}${token}`, REFRESH_TOKEN_TTL, data);
    // Tambahkan token ke set milik user (untuk revoke all)
    await redis.sAdd(`${REDIS_RT_USER_SET}${userId}`, token);
    // Set TTL pada user set agar tidak orphan
    await redis.expire(`${REDIS_RT_USER_SET}${userId}`, REFRESH_TOKEN_TTL);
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
      if (existingUser) throw AuthError.EmailAlreadyExist("Email sudah terdaftar.");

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

      return newUser;
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw CommonError.DatabaseError("Gagal menyimpan data pengguna.");
    }
  }

  async loginUser(email, password, fingerprint = {}) {
    try {
      const user = await this.prisma.user.findUnique({ where: { email } });
      if (!user) throw AuthError.InvalidCredentials("Email atau password tidak ditemukan.");

      if (!user.password) {
        throw AuthError.InvalidCredentials("Akun ini terdaftar via Google. Harap gunakan tombol Login Google.");
      }

      const isPasswordValid = await bcrypt.compare(password, user.password);
      if (!isPasswordValid) throw AuthError.InvalidCredentials("Email atau password tidak ditemukan.");

      const accessToken = this._generateAccessToken(user);
      const refreshToken = this._generateRefreshToken(user);

      // ✅ [REDIS] Simpan Refresh Token ke Redis (bukan PostgreSQL lagi)
      await this._saveRefreshTokenToRedis(refreshToken, user.id, fingerprint);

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
      let decoded;
      try {
        decoded = jwt.verify(oldToken, REFRESH_TOKEN_SECRET);
      } catch (jwtError) {
        if (jwtError.name === 'TokenExpiredError') {
          throw AuthError.SessionExpired("Refresh token telah kadaluarsa. Silakan login kembali.");
        }
        throw AuthError.InvalidToken("Refresh token tidak valid.");
      }

      // 2. 🛡️ TOKEN REUSE DETECTION (Replay Attack Defense)
      const wasRevoked = await this._isTokenRevoked(oldToken);
      if (wasRevoked) {
        console.warn(`[SECURITY] Token reuse terdeteksi untuk user ${decoded.userId}. Mencabut semua sesi.`);
        await this._revokeAllUserTokens(decoded.userId);
        throw AuthError.InvalidToken(
          "Aktivitas mencurigakan terdeteksi. Semua sesi telah dicabut untuk keamanan. Silakan login kembali."
        );
      }

      // 3. ✅ [REDIS] Cari token di Redis (bukan PostgreSQL)
      const storedData = await this._getRefreshTokenFromRedis(oldToken);
      if (!storedData) {
        throw AuthError.InvalidToken("Refresh token tidak ditemukan. Silakan login kembali.");
      }

      // 4. Ambil data user dari DB (user tetap di PostgreSQL)
      const user = await this.prisma.user.findUnique({
        where: { id: storedData.userId },
        select: { id: true, email: true, name: true, isSuperAdmin: true }
      });
      if (!user) throw AuthError.InvalidToken("User tidak ditemukan.");

      // 5. ROTASI TOKEN: Revoke old → Create new
      const newAccessToken = this._generateAccessToken(user);
      const newRefreshToken = this._generateRefreshToken(user);

      // ✅ [REDIS] Revoke old token & save new token
      await this._revokeRefreshToken(oldToken, user.id);
      await this._saveRefreshTokenToRedis(newRefreshToken, user.id, fingerprint);

      return {
        session: { access_token: newAccessToken, refresh_token: newRefreshToken, expires_in: 900 },
        user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
      };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      console.error("Refresh Error:", error.message);
      throw AuthError.InvalidToken("Sesi berakhir. Silakan login kembali.");
    }
  }

  async logoutUser(userId, token) {
    if (token) {
      // ✅ [REDIS] Hapus token spesifik dari Redis
      await this._revokeRefreshToken(token, userId);
    }
    return { success: true, message: "Berhasil keluar dan sesi dicabut." };
  }

  async forgotPassword(email) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim." };
    }

    const resetToken = jwt.sign(
      { userId: user.id, action: 'reset_password' },
      ACCESS_TOKEN_SECRET,
      { expiresIn: "15m" }
    );

    console.log(`\n================================`);
    console.log(`[EMAIL MOCK] Password Reset Token:`);
    console.log(`Email tujuan: ${email}`);
    console.log(`Token: ${resetToken}`);
    console.log(`================================\n`);

    return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim (Cek Console Log Backend)." };
  }

  async resetPassword(token, newPassword) {
    try {
      const decoded = jwt.verify(token, ACCESS_TOKEN_SECRET);
      
      if (decoded.action !== 'reset_password') {
        throw AuthError.InvalidToken("Token tidak sah untuk reset password.");
      }

      const user = await this.prisma.user.findUnique({ where: { id: decoded.userId } });
      if (!user) throw AuthError.UserNotFound("Pengguna tidak ditemukan.");

      const hashedPassword = await bcrypt.hash(newPassword, 10);

      await this.prisma.user.update({
        where: { id: user.id },
        data: { password: hashedPassword }
      });

      // ✅ [REDIS] Cabut semua refresh token aktif (user harus login ulang dengan password baru)
      await this._revokeAllUserTokens(user.id);

      return { message: "Kata sandi Anda berhasil diperbarui. Silakan login kembali dengan kata sandi baru." };
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        throw AuthError.InvalidToken("Link reset kata sandi telah kedaluwarsa. Silakan request kembali.");
      }
      throw AuthError.InvalidToken("Link reset kata sandi tidak valid atau rusak.");
    }
  }

  async handleOAuthCallback(accessToken, refreshToken) {
    throw CommonError.InternalServerError("OAuth tidak didukung pada repository ini.");
  }
}

export default PrismaAuthRepository;
