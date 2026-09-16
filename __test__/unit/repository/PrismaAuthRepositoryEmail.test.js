process.env.ACCESS_TOKEN_SECRET = "test-access-token-secret-for-jest-unit-tests-32chars";
process.env.REFRESH_TOKEN_SECRET = "test-refresh-token-secret-for-jest-unit-tests-32chars";
process.env.VERIFICATION_TOKEN_PEPPER = "test-pepper-for-jest-tests-12345";
process.env.NODE_ENV = "test";

import { jest } from "@jest/globals";
import bcrypt from "bcrypt";
import PrismaAuthRepository from "../../../src/repository/prisma/PrismaAuthRepository.js";

describe("PrismaAuthRepository — Email Normalization", () => {
  let mockPrisma;
  let authRepository;

  beforeEach(() => {
    mockPrisma = {
      $transaction: jest.fn(async (cb) => cb(mockPrisma)),
      user: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      verificationToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "vt-1", ...data })),
      },
      refreshToken: {
        create: jest.fn().mockResolvedValue({ id: "rt-1" }),
      },
    };

    authRepository = new PrismaAuthRepository(mockPrisma);
  });

  describe("registerUser", () => {
    it("mencari existing user dan membuat user baru dengan email lowercase + trim", async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockImplementation(({ data }) => Promise.resolve({ id: "u-1", ...data }));

      const result = await authRepository.registerUser("   Indra.User@EXAMPLE.COM   ", "Password123!", {
        name: "Indra User",
      });

      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
        where: { email: "indra.user@example.com" },
      });

      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: "indra.user@example.com",
          }),
        })
      );

      expect(result.email).toBe("indra.user@example.com");
    });
  });

  describe("loginUser", () => {
    it("mencari user dengan email lowercase + trim", async () => {
      const hashedPassword = await bcrypt.hash("Password123!", 10);
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "u-1",
        email: "indra.user@example.com",
        password: hashedPassword,
        isVerified: true,
        userStatus: "ACTIVE",
        deletedAt: null,
      });

      const result = await authRepository.loginUser("   INDRA.USER@Example.com   ", "Password123!");

      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
        where: { email: "indra.user@example.com" },
      });
      expect(result.user.email).toBe("indra.user@example.com");
    });
  });

  describe("forgotPassword", () => {
    it("mencari user dengan email lowercase + trim", async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "u-1",
        name: "Indra",
        email: "indra.user@example.com",
        deletedAt: null,
      });

      const result = await authRepository.forgotPassword("   INDRA.USER@Example.COM   ");

      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
        where: { email: "indra.user@example.com" },
      });
      expect(result.message).toContain("pengaturan ulang sandi");
    });
  });

  describe("handleGoogleAuth", () => {
    it("mencari user dengan email lowercase + trim", async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockImplementation(({ data }) => Promise.resolve({ id: "u-google-1", ...data }));

      const result = await authRepository.handleGoogleAuth({
        googleId: "google-uid-12345",
        email: "   Google.User@EXAMPLE.COM   ",
        name: "Google User",
        picture: "https://avatar.test/img.png",
      });

      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
        where: { email: "google.user@example.com" },
      });

      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: "google.user@example.com",
            googleId: "google-uid-12345",
          }),
        })
      );

      expect(result.user.email).toBe("google.user@example.com");
    });
  });
});
