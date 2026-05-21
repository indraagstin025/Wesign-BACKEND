import jwt from "jsonwebtoken";
import prisma from "../config/prismaClient.js";
import AuthError from "../errors/AuthError.js";
import asyncHandler from "../utils/asyncHandler.js";
import { cacheAside } from "../lib/cache.js";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;

if (!ACCESS_TOKEN_SECRET) {
  throw new Error("ACCESS_TOKEN_SECRET harus didefinisikan di environment variables.");
}

/**
 * [BE-15] Cache key untuk user lookup di authMiddleware.
 *
 * Setiap request authenticated → 1 query `prisma.user.findUnique` untuk
 * verifikasi user masih ada + ambil status. Sebelumnya tidak ada cache,
 * jadi user aktif yang spam navigation = ratusan query identik.
 *
 * Sekarang cache 5 menit. Trade-off: status change (suspend/disable)
 * tidak immediately effective — max 5 menit lag. Acceptable untuk
 * most cases. Untuk action critical, panggil `invalidateAuthUserCache(userId)`.
 *
 * Key pattern: `auth:user:{userId}`
 * TTL: 300 detik (5 menit)
 */
const AUTH_CACHE_TTL_SECONDS = 5 * 60;
const authUserCacheKey = (userId) => `auth:user:${userId}`;

/**
 * Helper untuk invalidate cache user di authMiddleware.
 * Panggil dari mutation yang ubah field user.{name,email,isSuperAdmin,userStatus}:
 * - userService.updateUserProfile / WithNewPicture / WithOldPicture
 * - adminService.updateUser
 * - adminService.deleteUser
 * - authService.logoutUser (best-effort, supaya next login fresh fetch)
 *
 * @param {string} userId
 */
export const invalidateAuthUserCache = async (userId) => {
  if (!userId) return;
  // Lazy import untuk hindari circular & supaya bila cache.js belum init
  // (misalnya di test env), fungsi ini tetap aman.
  const { invalidate } = await import("../lib/cache.js");
  await invalidate(authUserCacheKey(userId));
};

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

    // 4. Cari user di Database (dengan cache 5 menit — [BE-15]).
    //    Cache miss → fetch dari DB, masuk cache. Cache hit → langsung pakai.
    //    Bila Redis tidak tersedia, `cacheAside` fallback langsung call fn().
    const user = await cacheAside(
      authUserCacheKey(decoded.userId),
      () =>
        prisma.user.findUnique({
          where: { id: decoded.userId },
          select: {
            id: true,
            email: true,
            name: true,
            isSuperAdmin: true,
            userStatus: true,
          },
        }),
      AUTH_CACHE_TTL_SECONDS,
    );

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
    //
    // [LOG-NOISE] Pakai console.warn (bukan error) untuk TokenExpiredError
    // karena ini expected behavior — access token short-lived akan expired
    // secara natural dan frontend handle via auto-refresh interceptor di
    // services/api.js. Log sebagai error bikin false alarm di monitoring.
    // JsonWebTokenError (signature invalid, malformed, dll) tetap pakai
    // error level karena indikasi tampering atau bug.
    if (error.name === "TokenExpiredError") {
      console.warn("JWT Verification: TokenExpiredError (expected, frontend will auto-refresh)");
      throw AuthError.SessionExpired("Sesi berakhir. Silakan login kembali.");
    }
    console.error("JWT Verification Error:", error.name || "UnknownError");
    throw AuthError.InvalidToken("Token tidak valid atau sudah kadaluarsa.");
  }
});

export default authMiddleware;
