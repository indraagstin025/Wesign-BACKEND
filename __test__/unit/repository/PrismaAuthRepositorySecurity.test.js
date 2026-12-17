process.env.ACCESS_TOKEN_SECRET = "test-access-token-secret-for-jest-unit-tests-32chars";
process.env.REFRESH_TOKEN_SECRET = "test-refresh-token-secret-for-jest-unit-tests-32chars";
process.env.VERIFICATION_TOKEN_PEPPER = "test-pepper-for-jest-tests-12345";
process.env.NODE_ENV = "test";

import { jest } from "@jest/globals";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import PrismaAuthRepository from "../../../src/repository/prisma/PrismaAuthRepository.js";
import { hashRefreshToken } from "../../../src/utils/refreshTokenHelper.js";

const makeUser = (overrides = {}) => ({
  id: "user-1",
  email: "user@example.com",
  name: "User Satu",
  isSuperAdmin: false,
  isVerified: true,
  userStatus: "ACTIVE",
  deletedAt: null,
  ...overrides,
});

const makeStoredToken = (token, user, overrides = {}) => ({
  id: "rt-old",
  token: hashRefreshToken(token),
  userId: user.id,
  isRevoked: false,
  revokedAt: null,
  replacedById: null,
  expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  userAgent: "jest-agent",
  user,
  ...overrides,
});

describe("PrismaAuthRepository - security regressions", () => {
  let mockPrisma;
  let repository;
  let user;

  beforeEach(() => {
    user = makeUser();
    mockPrisma = {
      $transaction: jest.fn(async (callback) => callback(mockPrisma)),
      user: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      refreshToken: {
        findUnique: jest.fn(),
        create: jest.fn(async ({ data }) => data),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      verificationToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn(async ({ data }) => data),
      },
    };
    repository = new PrismaAuthRepository(mockPrisma);
  });

  it("merotasi refresh token secara atomik dan menyimpan hash, bukan token mentah", async () => {
    const oldToken = repository._generateRefreshToken(user, Math.floor(Date.now() / 1000) - 5, false);
    mockPrisma.refreshToken.findUnique.mockResolvedValue(makeStoredToken(oldToken, user));

    const result = await repository.refreshToken(oldToken, {
      ip: "127.0.0.1",
      userAgent: "Jest-Agent",
    });

    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "rt-old", isRevoked: false }),
        data: expect.objectContaining({ isRevoked: true }),
      }),
    );

    const created = mockPrisma.refreshToken.create.mock.calls[0][0].data;
    expect(created.token).toMatch(/^[a-f0-9]{64}$/);
    expect(created.token).not.toBe(result.session.refresh_token);
    expect(result.session.refresh_token).not.toBe(oldToken);
  });

  it("menolak request refresh kedua saat klaim atomik kalah balapan", async () => {
    const oldToken = repository._generateRefreshToken(user, Math.floor(Date.now() / 1000) - 5, false);
    mockPrisma.refreshToken.findUnique.mockResolvedValue(makeStoredToken(oldToken, user));
    mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      repository.refreshToken(oldToken, { userAgent: "Jest-Agent" }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it("menolak refresh untuk akun yang disuspend", async () => {
    const suspended = makeUser({ userStatus: "SUSPENDED" });
    const oldToken = repository._generateRefreshToken(suspended, Math.floor(Date.now() / 1000) - 5, false);
    mockPrisma.refreshToken.findUnique.mockResolvedValue(makeStoredToken(oldToken, suspended));

    await expect(
      repository.refreshToken(oldToken, { userAgent: "Jest-Agent" }),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it("mencabut semua sesi saat User-Agent tidak cocok", async () => {
    const oldToken = repository._generateRefreshToken(user, Math.floor(Date.now() / 1000) - 5, false);
    mockPrisma.refreshToken.findUnique.mockResolvedValue(makeStoredToken(oldToken, user));

    await expect(
      repository.refreshToken(oldToken, { userAgent: "Perangkat-Lain" }),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN" });
    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: user.id, isRevoked: false }),
      }),
    );
  });

  it("menolak refresh JWT tanpa issuer/audience yang benar", async () => {
    const legacyToken = jwt.sign(
      { userId: user.id, session_started_at: Math.floor(Date.now() / 1000) },
      process.env.REFRESH_TOKEN_SECRET,
      { expiresIn: "7d" },
    );

    await expect(repository.refreshToken(legacyToken, {})).rejects.toMatchObject({
      code: "INVALID_TOKEN",
    });
    expect(mockPrisma.refreshToken.findUnique).not.toHaveBeenCalled();
  });

  it("mencabut password dan seluruh refresh token dalam satu transaksi reset", async () => {
    const oldHash = await bcrypt.hash("OldPassword1!", 4);
    jest.spyOn(repository, "verifyAndConsumeToken").mockResolvedValue({
      user: makeUser({ password: oldHash }),
      token: {},
    });
    jest.spyOn(repository, "_revokeAllUserTokens").mockResolvedValue(true);

    const result = await repository.resetPassword("a".repeat(64), "NewPassword1!");

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: user.id },
        data: expect.objectContaining({ password: expect.any(String) }),
      }),
    );
    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: user.id, isRevoked: false },
        data: expect.objectContaining({ isRevoked: true }),
      }),
    );
    expect(result.userId).toBe(user.id);
  });

  it("tidak auto-link akun lokal yang belum terverifikasi dan menonaktifkan password lokal", async () => {
    const unverified = makeUser({
      isVerified: false,
      password: "hash-penyerang",
      authProvider: "local",
      googleId: null,
    });
    mockPrisma.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(unverified);

    await expect(
      repository.handleGoogleAuth(
        {
          googleId: "google-1",
          email: unverified.email,
          name: "Korban",
        },
        {},
      ),
    ).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });

    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: unverified.id },
        data: { password: null },
      }),
    );
    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: unverified.id, isRevoked: false },
      }),
    );
    expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it("menghapus password lokal dan mencabut sesi lama saat linking Google pada akun terverifikasi", async () => {
    const verified = makeUser({
      isVerified: true,
      password: "hash-lokal",
      authProvider: "local",
      googleId: null,
    });
    mockPrisma.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(verified);
    mockPrisma.user.update.mockResolvedValue({
      ...verified,
      googleId: "google-1",
      password: null,
      authProvider: "google",
    });

    const result = await repository.handleGoogleAuth(
      {
        googleId: "google-1",
        email: verified.email,
        name: verified.name,
      },
      { ip: "127.0.0.1", userAgent: "Jest-Agent" },
    );

    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: verified.id },
        data: expect.objectContaining({
          googleId: "google-1",
          password: null,
          isVerified: true,
        }),
      }),
    );
    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: verified.id, isRevoked: false },
      }),
    );
    expect(mockPrisma.refreshToken.create).toHaveBeenCalledTimes(1);
    expect(result.session.refresh_token).toBeTruthy();
  });

  it("memakai transaction client yang diberikan untuk pembuatan token verifikasi", async () => {
    const tx = {
      verificationToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn(async ({ data }) => data),
      },
    };

    const result = await repository.createVerificationToken(
      user.id,
      "EMAIL_VERIFICATION",
      { expiresInSeconds: 60 },
      tx,
    );

    expect(tx.verificationToken.updateMany).toHaveBeenCalled();
    expect(tx.verificationToken.create).toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(result.token).toMatch(/^[a-f0-9]{64}$/);
  });
});
