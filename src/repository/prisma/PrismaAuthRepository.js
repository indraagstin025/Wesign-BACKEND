import AuthRepository from "../interface/AuthRepository.js";
import AuthError from "../../errors/AuthError.js";
import CommonError from "../../errors/CommonError.js";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;
const REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET;
const RESET_TOKEN_SECRET = process.env.RESET_TOKEN_SECRET || ACCESS_TOKEN_SECRET;

if (!ACCESS_TOKEN_SECRET || !REFRESH_TOKEN_SECRET) {
  throw new Error("ACCESS_TOKEN_SECRET dan REFRESH_TOKEN_SECRET harus didefinisikan di environment variables.");
}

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
          company: additionalData?.isCompany ? additionalData?.name : null, // Merekam isCompany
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

      // Simpan Refresh Token ke DB dengan fingerprint
      await this.prisma.refreshToken.create({
        data: {
          token: refreshToken,
          userId: user.id,
          ipAddress: fingerprint.ip,
          userAgent: fingerprint.userAgent,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) // 7 Hari
        }
      });

      return {
        session: { access_token: accessToken, refresh_token: refreshToken, expires_in: 900 },
        user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
      };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw CommonError.InternalServerError(error.message);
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

      // 2. Cari token di DB
      const storedToken = await this.prisma.refreshToken.findUnique({
        where: { token: oldToken },
        include: { user: true }
      });

      if (!storedToken) {
        throw AuthError.InvalidToken("Refresh token tidak ditemukan. Silakan login kembali.");
      }

      // 3. 🛡️ TOKEN REUSE DETECTION dengan GRACE PERIOD
      //
      // [H-10] Sebelumnya: setiap token revoked yang dipakai ulang langsung
      //   revoke ALL sesi user — agresif untuk skenario benign multi-tab di
      //   mana 2 tab refresh hampir bersamaan, salah satu lihat token revoked
      //   dari tab lain dan ter-trigger.
      //
      //   Sekarang: cek `revokedAt` — kalau revoke baru terjadi dalam
      //   GRACE_SECONDS terakhir, asumsikan benign rotation race. Re-issue
      //   token dari `replacedById` (token baru yang sudah dibuat sebelumnya)
      //   alih-alih revoke semua. Bila revoked > grace period → masih asumsi
      //   theft, revoke semua sesuai pattern semula.
      const GRACE_SECONDS = 10;
      if (storedToken.isRevoked) {
        const revokedAt = storedToken.revokedAt;
        const withinGrace = revokedAt && (Date.now() - new Date(revokedAt).getTime()) < GRACE_SECONDS * 1000;

        if (withinGrace && storedToken.replacedById) {
          // Benign reuse — kembalikan token replacement (yang sudah ada).
          const replacement = await this.prisma.refreshToken.findUnique({
            where: { id: storedToken.replacedById },
            include: { user: true },
          });
          if (replacement && !replacement.isRevoked && replacement.expiresAt > new Date()) {
            console.warn(`[AUTH] Benign refresh reuse dalam ${GRACE_SECONDS}s grace untuk user ${storedToken.userId} — re-issue dari replacement.`);
            const user = replacement.user;
            const newAccessToken = this._generateAccessToken(user);
            return {
              session: { access_token: newAccessToken, refresh_token: replacement.token, expires_in: 900 },
              user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
            };
          }
        }

        // Reuse di luar grace period atau replacement tidak valid → token theft.
        console.warn(`[SECURITY] Token reuse terdeteksi untuk user ${storedToken.userId} (di luar grace ${GRACE_SECONDS}s). Mencabut semua sesi.`);
        await this.prisma.refreshToken.updateMany({
          where: { userId: storedToken.userId, isRevoked: false },
          data: { isRevoked: true, revokedAt: new Date() }
        });
        throw AuthError.InvalidToken(
          "Aktivitas mencurigakan terdeteksi. Semua sesi telah dicabut untuk keamanan. Silakan login kembali."
        );
      }

      // 4. Cek expired di DB level
      if (storedToken.expiresAt < new Date()) {
        throw AuthError.SessionExpired("Refresh token telah kadaluarsa. Silakan login kembali.");
      }

      // 5. ROTASI TOKEN — Atomic transaction.
      //   [H-10] Track replacement chain (replacedById + revokedAt) agar
      //   benign reuse di tab lain bisa dideteksi via grace period.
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

      return {
        session: { access_token: newAccessToken, refresh_token: newRefreshToken, expires_in: 900 },
        user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
      };
    } catch (error) {
      // Re-throw AuthError langsung (jangan bungkus lagi)
      if (error instanceof AuthError) throw error;
      console.error("Refresh Error:", error.message);
      throw AuthError.InvalidToken("Sesi berakhir. Silakan login kembali.");
    }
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

  async forgotPassword(email) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      // Keamanan standar: jangan beri tahu apakah email ada atau tidak
      return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim." };
    }

    // Buat JWT Token khusus reset password (kadaluarsa dalam 15 menit)
    const resetToken = jwt.sign(
      { userId: user.id, action: 'reset_password' },
      RESET_TOKEN_SECRET,
      { expiresIn: "15m" }
    );

    // Kirim email reset password via EmailService
    const resetBaseUrl = process.env.RESET_PASSWORD_URL || "http://localhost:5173/reset-password";
    const resetUrl = `${resetBaseUrl}?token=${resetToken}`;

    if (this.emailService) {
      const result = await this.emailService.sendResetPasswordEmail(email, resetUrl, user.name);
      if (!result) {
        console.warn(`[Auth] Email reset password gagal terkirim ke ${email}. Token tetap valid.`);
      }
    } else {
      // Fallback: log ke console (development tanpa EmailService)
      console.log(`\n================================`);
      console.log(`[EMAIL FALLBACK] Password Reset Link:`);
      console.log(`Email: ${email}`);
      console.log(`URL: ${resetUrl}`);
      console.log(`================================\n`);
    }

    return { message: "Jika email tersebut terdaftar, tautan pengaturan ulang sandi telah dikirim." };
  }

  async resetPassword(token, newPassword) {
    try {
      const decoded = jwt.verify(token, RESET_TOKEN_SECRET);
      
      if (decoded.action !== 'reset_password') {
        throw AuthError.InvalidToken("Token tidak sah untuk reset password.");
      }

      const user = await this.prisma.user.findUnique({ where: { id: decoded.userId } });
      if (!user) throw AuthError.UserNotFound("Pengguna tidak ditemukan.");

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
        data: { password: hashedPassword }
      });

      // Opsional: Cabut semua refresh token aktif jika pengguna mereset sandi
      await this.prisma.refreshToken.deleteMany({ where: { userId: user.id } });

      return { message: "Kata sandi Anda berhasil diperbarui. Silakan login kembali dengan kata sandi baru." };
    } catch (error) {
      // Re-throw AuthError langsung (PasswordTooWeak, UserNotFound, dll)
      if (error instanceof AuthError) throw error;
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
