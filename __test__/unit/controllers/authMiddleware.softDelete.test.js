/**
 * @file authMiddleware.softDelete.test.js
 * @description [T-4.1] Membuktikan bahwa access token user yang sudah
 * di-soft-delete DITOLAK oleh authMiddleware meskipun JWT masih valid.
 *
 * Strategi mock:
 * - `cacheAside` di-mock agar mengembalikan user objek yang dikontrol test.
 * - `authMiddleware` di-require() secara lazy di dalam beforeAll() supaya
 *   process.env.ACCESS_TOKEN_SECRET sudah ter-set saat modul di-load
 *   (babel-jest hoists import→require ke atas file, SEBELUM process.env assignment).
 */

import { jest } from "@jest/globals";
import jwt from "jsonwebtoken";

// Mock harus dideklarasikan sebelum lazy-require (babel-jest hoist jest.mock ke atas)
jest.mock("../../../src/lib/cache.js", () => ({
  cacheAside: jest.fn(),
  invalidate: jest.fn(),
  isReady: jest.fn(() => false),
}));

jest.mock("../../../src/config/prismaClient.js", () => ({
  getPrisma: jest.fn(() => ({
    user: { findUnique: jest.fn() },
  })),
}));

jest.mock("../../../src/utils/authCookieHelper.js", () => ({
  ACCESS_COOKIE_NAME: "wesign_access",
}));

// Import cacheAside dari modul yang sudah di-mock (aman — tidak ada env check)
import { cacheAside } from "../../../src/lib/cache.js";

// authMiddleware di-load di beforeAll() agar env var sudah ter-set lebih dulu
let authMiddleware;

beforeAll(() => {
  // Env var HARUS di-set sebelum require() authMiddleware karena modul tersebut
  // melempar Error di level modul jika ACCESS_TOKEN_SECRET tidak ada.
  process.env.ACCESS_TOKEN_SECRET = "test-access-secret-at-least-32-characters";
  process.env.NODE_ENV = "test";

  // require() (bukan import) supaya tidak di-hoist oleh babel-jest
  authMiddleware = require("../../../src/middleware/authMiddleware.js").default;
});

// -----------------------------------------------------------------
// Helper factories
// -----------------------------------------------------------------
function makeToken(userId) {
  return jwt.sign(
    { userId, email: "user@example.com", isSuperAdmin: false },
    process.env.ACCESS_TOKEN_SECRET,
    {
      expiresIn: "15m",
      issuer: process.env.JWT_ISSUER || "digisign-api",
      audience: process.env.JWT_AUDIENCE || "digisign-client",
    }
  );
}

function makeUser(overrides = {}) {
  return {
    id: "user-test-id",
    email: "user@example.com",
    name: "Test User",
    phoneNumber: null,
    title: null,
    address: null,
    profilePictureUrl: null,
    isSuperAdmin: false,
    userStatus: "ACTIVE",
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

// -----------------------------------------------------------------
describe("authMiddleware — T-4.1 Soft Delete Guard", () => {
  let req, res, next;

  beforeEach(() => {
    req = { cookies: {}, headers: {} };
    res = {};
    next = jest.fn();
    jest.clearAllMocks();
  });

  it("user aktif (deletedAt = null) lolos dan req.user terisi", async () => {
    const userId = "user-aktif-001";
    req.cookies["wesign_access"] = makeToken(userId);
    cacheAside.mockResolvedValue(makeUser({ id: userId, deletedAt: null }));

    await authMiddleware(req, res, next);

    // next() tanpa argumen = lanjut ke handler berikutnya
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeDefined();
    expect(req.user.id).toBe(userId);
  });

  it("user soft-deleted (deletedAt terisi) DITOLAK meskipun JWT masih valid", async () => {
    const userId = "user-softdeleted-002";
    req.cookies["wesign_access"] = makeToken(userId);
    cacheAside.mockResolvedValue(
      makeUser({ id: userId, deletedAt: new Date("2026-09-15T00:00:00Z") })
    );

    await authMiddleware(req, res, next);

    // next(err) harus dipanggil dengan pesan yang menyebut "dinonaktifkan"
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("dinonaktifkan"),
      })
    );
    expect(req.user).toBeUndefined();
  });

  it("cacheAside mengembalikan null (user tidak ditemukan) → ditolak", async () => {
    req.cookies["wesign_access"] = makeToken("user-ghost-003");
    cacheAside.mockResolvedValue(null);

    await authMiddleware(req, res, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("tidak ditemukan"),
      })
    );
    expect(req.user).toBeUndefined();
  });

  it("tidak ada token → MissingToken error", async () => {
    await authMiddleware(req, res, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("Token tidak ditemukan"),
      })
    );
  });
});
