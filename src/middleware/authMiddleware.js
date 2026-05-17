import jwt from "jsonwebtoken";
import prisma from "../config/prismaClient.js";
import AuthError from "../errors/AuthError.js";
import asyncHandler from "../utils/asyncHandler.js";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;

if (!ACCESS_TOKEN_SECRET) {
  throw new Error("ACCESS_TOKEN_SECRET harus didefinisikan di environment variables.");
}

/**
 * Middleware untuk memproteksi rute privat menggunakan JWT Kustom.
 */
const authMiddleware = asyncHandler(async (req, res, next) => {
  let token;

  // 1. Cek token di Header Authorization
  if (req.headers.authorization && req.headers.authorization.startsWith("Bearer")) {
    token = req.headers.authorization.split(" ")[1];
  }

  if (!token) {
    throw AuthError.MissingToken("Akses ditolak. Token tidak ditemukan.");
  }

  try {
    // 3. Verifikasi JWT
    const decoded = jwt.verify(token, ACCESS_TOKEN_SECRET);

    // 4. Cari user di Database
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        email: true,
        name: true,
        isSuperAdmin: true,
        userStatus: true,
      },
    });

    if (!user) {
      throw AuthError.UserNotFound("Akun pengguna tidak ditemukan di sistem kami.");
    }

    // Check if user account is active/suspended
    if (user.userStatus && user.userStatus !== "ACTIVE" && user.userStatus !== "FREE") {
      throw AuthError.InvalidCredentials(`Akun Anda telah ${user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}. Hubungi admin untuk informasi lebih lanjut.`);
    }

    // 5. Attach user ke Request
    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.isSuperAdmin ? "super_admin" : "basic_user",
      userStatus: user.userStatus || "FREE",
    };

    next();
  } catch (error) {
    // [FIX SECURITY-L3] Log nama error saja (mis. `TokenExpiredError`,
    // `JsonWebTokenError`) — bukan `error.message` yang bisa berisi detail
    // implementasi (`"jwt malformed"`, `"invalid signature"`, dll). Detail
    // tersebut bermanfaat untuk debug tapi memberi profile sistem ke pihak
    // yang membaca log aggregator. Nama error cukup untuk diagnostik umum.
    console.error("JWT Verification Error:", error.name || "UnknownError");
    if (error.name === "TokenExpiredError") {
      throw AuthError.SessionExpired("Sesi berakhir. Silakan login kembali.");
    }
    throw AuthError.InvalidToken("Token tidak valid atau sudah kadaluarsa.");
  }
});

export default authMiddleware;
