import AuthRepository from "../interface/AuthRepository.js";
import AuthError from "../../errors/AuthError.js";
import CommonError from "../../errors/CommonError.js";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";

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

  async registerUser(email, password, additionalData) {
    try {
      // Cek apakah email sudah ada
      const existingUser = await this.prisma.user.findUnique({ where: { email } });
      if (existingUser) {
        throw AuthError.EmailAlreadyExist("Email sudah terdaftar.");
      }

      // Hash password
      const saltRounds = 10;
      const hashedPassword = await bcrypt.hash(password, saltRounds);

      // Simpan ke database
      const newUser = await this.prisma.user.create({
        data: {
          id: crypto.randomUUID(), // Assuming UUID
          email,
          password: hashedPassword,
          name: additionalData?.name || email.split("@")[0],
          phoneNumber: additionalData?.phoneNumber,
          address: additionalData?.address,
        },
        select: {
          id: true,
          email: true,
          name: true,
        }
      });

      return newUser;
    } catch (error) {
      if (error instanceof AuthError) throw error;
      console.error("Prisma User Create Error:", error);
      throw CommonError.DatabaseError("Gagal menyimpan data pengguna.");
    }
  }

  async loginUser(email, password) {
    try {
      const user = await this.prisma.user.findUnique({
        where: { email },
      });

      if (!user) {
        throw AuthError.InvalidCredentials("Email atau password salah.");
      }

      if (!user.password) {
        throw AuthError.InvalidCredentials("Pengguna ini menggunakan metode login pihak ketiga (Google). Silakan gunakan login Google.");
      }

      const isPasswordValid = await bcrypt.compare(password, user.password);
      if (!isPasswordValid) {
         throw AuthError.InvalidCredentials("Email atau password salah.");
      }

      // Generate Tokens
      const access_token = jwt.sign(
        { userId: user.id, email: user.email },
        ACCESS_TOKEN_SECRET,
        { expiresIn: "1h" }
      );

      const refresh_token = jwt.sign(
        { userId: user.id },
        REFRESH_TOKEN_SECRET,
        { expiresIn: "7d" }
      );

      // Kembalikan format yang sama seperti SupabaseAuthRepository agar Controller tidak perlu diubah banyak
      return {
        session: { access_token, refresh_token, expires_in: 3600 },
        user: { id: user.id, email: user.email, name: user.name, isSuperAdmin: user.isSuperAdmin }
      };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      console.error("Prisma Login Error:", error);
      throw CommonError.InternalServerError("Terjadi kesalahan sistem saat login.");
    }
  }

  async logoutUser() {
    // Pada skenario JWT standar, logout dihandle di frontend dengan menghapus cookie/token.
    // Di sisi backend kita bisa mengembalikan success message. Jika menggunakan stateful token/blacklist, ini tempat menghapusnya.
    return { message: "Logout berhasil." };
  }

  async forgotPassword(email) {
    // TODO: Implement token manual email sending (Nodemailer, dll)
    throw CommonError.InternalServerError("Metode forgotPassword belum diimplementasi di mode Custom Auth.");
  }

  async resetPassword(accessToken, refreshToken, newPassword) {
    // TODO: Implement custom reset logic
     throw CommonError.InternalServerError("Metode resetPassword belum diimplementasi di mode Custom Auth.");
  }

  async handleOAuthCallback(accessToken, refreshToken) {
    throw CommonError.InternalServerError("Metode OAuth Callback belum diimplementasi di mode Custom Auth.");
  }
}

export default PrismaAuthRepository;
