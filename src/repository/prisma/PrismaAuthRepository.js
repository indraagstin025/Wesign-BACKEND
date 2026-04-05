import AuthRepository from "../interface/AuthRepository.js";
import AuthError from "../../errors/AuthError.js";
import CommonError from "../../errors/CommonError.js";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "super-secret-key-123";
const REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET || "super-secret-refresh-key-456";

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
      // 1. Verifikasi JWT
      const decoded = jwt.verify(oldToken, REFRESH_TOKEN_SECRET);
      
      // 2. Cari di DB
      const storedToken = await this.prisma.refreshToken.findUnique({
        where: { token: oldToken },
        include: { user: true }
      });

      if (!storedToken || storedToken.isRevoked || storedToken.expiresAt < new Date()) {
        throw AuthError.InvalidToken("Refresh token tidak valid atau telah dicabut.");
      }

      // 3. Deteksi Sesi Mencurigakan (IP/User-Agent mismatch - Opsional/Permisi User)
      // Jika ingin sangat ketat:
      // if (storedToken.ipAddress !== fingerprint.ip) throw AuthError.InvalidToken("Akses terdeteksi dari lokasi berbeda. Harap login ulang.");

      // 4. ROTASI TOKEN: Hapus yang lama, buat yang baru
      await this.prisma.refreshToken.delete({ where: { id: storedToken.id } });

      const user = storedToken.user;
      const newAccessToken = this._generateAccessToken(user);
      const newRefreshToken = this._generateRefreshToken(user);

      // Simpan Refresh Token baru
      await this.prisma.refreshToken.create({
        data: {
          token: newRefreshToken,
          userId: user.id,
          ipAddress: fingerprint.ip,
          userAgent: fingerprint.userAgent,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
        }
      });

      return {
        session: { access_token: newAccessToken, refresh_token: newRefreshToken, expires_in: 900 },
        user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
      };
    } catch (error) {
      console.error("Refresh Error:", error.message);
      throw AuthError.InvalidToken("Sesi berakhir (Invalid Refresh). Silakan login kembali.");
    }
  }

  async logoutUser(userId, token) {
    if (token) {
      // Hapus token spesifik dari DB
      await this.prisma.refreshToken.deleteMany({
        where: { token: token, userId: userId }
      }).catch(() => {});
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
      ACCESS_TOKEN_SECRET,
      { expiresIn: "15m" }
    );

    // Di skenario nyata, panggil layanan Email (SendGrid/Nodemailer)
    // Untuk tahap Alpha ini, kita simulasikan dengan menampilkan token ke Server Log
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

      // Opsional: Cabut semua refresh token aktif jika pengguna mereset sandi
      await this.prisma.refreshToken.deleteMany({ where: { userId: user.id } });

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
