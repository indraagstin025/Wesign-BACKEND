import jwt from "jsonwebtoken";
import { getPrisma } from "../config/prismaClient.js";
import AuthError from "../errors/AuthError.js";
import asyncHandler from "../utils/asyncHandler.js";
import { cacheAside } from "../lib/cache.js";
import {
  ACCESS_COOKIE_NAME,
  SESSION_ABSOLUTE_TTL_SECONDS,
  SESSION_IDLE_TTL_SECONDS,
} from "../utils/authCookieHelper.js";
import { jwtVerifyOptions } from "../config/authJwt.js";
import logger from "../utils/logger.js";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;

if (!ACCESS_TOKEN_SECRET) {
  throw new Error("ACCESS_TOKEN_SECRET harus didefinisikan di environment variables.");
}

/**
 * [BE-15] Cache key untuk user lookup di authMiddleware.
 *
 * [PERF] Menggunakan key yang sama dengan userService.getMyProfile
 * (`user:profile:{userId}`) supaya hanya ada 1 cache entry per user.
 * Sebelumnya authMiddleware dan userService masing-masing punya cache key
 * sendiri (`auth:user:` vs `user:profile:`), yang menyebabkan 2 Redis
 * round-trip per authenticated request.
 *
 * Field set: superset (semua field yang dibutuhkan authMiddleware DAN
 * profile endpoint). authMiddleware hanya baca id/email/name/isSuperAdmin/
 * userStatus; sisanya di-cache untuk dipakai userService tanpa DB query ulang.
 *
 * TTL: 60 detik (dapat dioverride AUTH_CACHE_TTL_SECONDS). Perubahan
 * status admin juga menginvalidasi key ini; TTL pendek membatasi lag bila
 * ada jalur perubahan status lain.
 */
const AUTH_CACHE_TTL_SECONDS = Number(process.env.AUTH_CACHE_TTL_SECONDS) || 60;
const profileCacheKey = (userId) => `user:profile:${userId}`;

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
  const { invalidate } = await import("../lib/cache.js");
  await invalidate(profileCacheKey(userId));
};

/**
 * Middleware untuk memproteksi rute privat menggunakan JWT Kustom.
 */
const authMiddleware = asyncHandler(async (req, res, next) => {
  let token = req.cookies?.[ACCESS_COOKIE_NAME];

  // [FASE-3 TRANSISI] Fallback: Cek token di Header Authorization.
  // WAJIB DIHAPUS sebelum deployment production (cutover Fase 4 selesai).
  // Setelah frontend migrasikan semua request ke cookie sesi, baris ini TIDAK
  // boleh dipertahankan â€” jalur Bearer permanen membuka pintu bagi XSS yang
  // membaca token dari localStorage dan memforwarding-nya via Authorization header.
  // Target penghapusan: saat frontend telah lulus E2E cookie auth test.
  if (!token && req.headers.authorization && req.headers.authorization.startsWith("Bearer")) {
    token = req.headers.authorization.split(" ")[1];
  }

  if (!token) {
    throw AuthError.MissingToken("Akses ditolak. Token tidak ditemukan.");
  }

  try {
    // 3. Verifikasi JWT
    const decoded = jwt.verify(token, ACCESS_TOKEN_SECRET, jwtVerifyOptions);

    // 3b. Batas absolut 10 jam juga ditegakkan di access token. Refresh
    // sudah menolak setelah 10 jam, tetapi access token yang diterbitkan
    // sesaat sebelum batas masih bisa hidup sampai 15 menit melewatinya.
    const sessionStartedAt =
      Number(decoded.session_started_at) || Number(decoded.iat);
    const now = Math.floor(Date.now() / 1000);
    if (sessionStartedAt && now >= sessionStartedAt + SESSION_ABSOLUTE_TTL_SECONDS) {
      throw AuthError.SessionExpired(
        "Sesi maksimum 10 jam telah berakhir. Silakan login kembali.",
      );
    }

    const tokenIssuedAt = Number(decoded.iat) || now;
    if (tokenIssuedAt && now >= tokenIssuedAt + SESSION_IDLE_TTL_SECONDS) {
      throw AuthError.SessionExpired(
        "Sesi berakhir karena tidak ada aktivitas selama 1 jam. Silakan login kembali.",
      );
    }

    req.auth = {
      sessionStartedAt,
      tokenIssuedAt,
      rememberMe: decoded.remember_me === true,
    };

    // 4. Cari user di Database (dengan cache 60 detik - [BE-15]).
    //    [PERF] Pakai key `user:profile:{userId}` yang sama dengan
    //    userService.getMyProfile. Satu cache entry = satu Redis GET.
    const user = await cacheAside(
      profileCacheKey(decoded.userId),
      () =>
        getPrisma().user.findUnique({
          where: { id: decoded.userId },
          select: {
            id: true,
            email: true,
            name: true,
            phoneNumber: true,
            title: true,
            company: true,
            address: true,
            profilePictureUrl: true,
            isSuperAdmin: true,
            userStatus: true,
            tourProgress: true,
            deletedAt: true,
            createdAt: true,
            updatedAt: true,
          },
        }),
      AUTH_CACHE_TTL_SECONDS,
    );

    if (!user) {
      throw AuthError.UserNotFound("Akun pengguna tidak ditemukan di sistem kami.");
    }

    // [FASE-4] Tolak user yang sudah di-soft-delete.
    // Tanpa guard ini, token yang diterbitkan sebelum soft-delete tetap valid
    // sampai expired (maks 15 menit) dan bisa digunakan untuk akses API.
    if (user.deletedAt) {
      throw AuthError.InvalidCredentials("Akun ini telah dinonaktifkan. Silakan hubungi administrator.");
    }

    // Check if user account is active/suspended
    if (user.userStatus && user.userStatus !== "ACTIVE" && user.userStatus !== "FREE") {
      throw AuthError.InvalidCredentials(`Akun Anda telah ${user.userStatus === "SUSPENDED" ? "di-suspend" : "di-disable"}. Hubungi admin untuk informasi lebih lanjut.`);
    }

    // 5. Attach user ke Request (minimal fields untuk auth)
    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.isSuperAdmin ? "super_admin" : "basic_user",
      userStatus: user.userStatus || "ACTIVE",
    };

    // [PERF] Attach full profile untuk downstream controller (e.g. /users/me)
    // supaya tidak perlu Redis GET ulang untuk key yang sama.
    req.userProfile = user;

    next();
  } catch (error) {
    // Rethrow AuthError yang sudah spesifik (e.g. UserNotFound, InvalidCredentials)
    if (error instanceof AuthError) {
      throw error;
    }

    // [FIX SECURITY-L3] Log nama error saja (mis. `TokenExpiredError`,
    // `JsonWebTokenError`) - bukan `error.message` yang bisa berisi detail
    // implementasi (`"jwt malformed"`, `"invalid signature"`, dll). Detail
    // tersebut bermanfaat untuk debug tapi memberi profile sistem ke pihak
    // yang membaca log aggregator. Nama error cukup untuk diagnostik umum.
    //
    // [LOG-NOISE] TokenExpiredError adalah expected behavior â€” access token
    // short-lived akan expired secara natural dan frontend handle via
    // auto-refresh interceptor di services/api.js. Tiap user aktif
    // generate ini setiap ~15 menit â€” tidak ada nilai diagnostik untuk
    // di-log. Suppress totally. JsonWebTokenError (signature invalid,
    // malformed) tetap log error level karena indikasi tampering atau bug.
    if (error.name === "TokenExpiredError") {
      throw AuthError.SessionExpired("Sesi berakhir. Silakan login kembali.");
    }
    logger.error(`JWT Verification Error: ${error.name || "UnknownError"}`);
    throw AuthError.InvalidToken("Token tidak valid atau sudah kadaluarsa.");
  }
});

export default authMiddleware;
