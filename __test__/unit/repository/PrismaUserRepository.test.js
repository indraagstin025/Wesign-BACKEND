import { jest } from "@jest/globals";
import PrismaUserRepository from "../../../src/repository/prisma/PrismaUserRepository.js";
import CommonError from "../../../src/errors/CommonError.js";

describe("PrismaUserRepository - Email Handling & Profile Allowlist", () => {
  let mockPrisma;
  let userRepository;

  beforeEach(() => {
    mockPrisma = {
      user: {
        create: jest.fn(),
        update: jest.fn(),
        findUnique: jest.fn(),
      },
    };
    userRepository = new PrismaUserRepository(mockPrisma);
  });

  describe("createUser", () => {
    it("menormalisasi email menjadi lowercase dan trim saat membuat user baru", async () => {
      mockPrisma.user.create.mockImplementation(({ data }) => Promise.resolve({ id: "u-1", ...data }));

      const result = await userRepository.createUser({
        name: "Test User",
        email: "   Test.User@EXAMPLE.COM   ",
        password: "Password123!",
      });

      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: "Test User",
            email: "test.user@example.com",
          }),
        })
      );
      expect(result.email).toBe("test.user@example.com");
    });

    it("menolak pembuatan user jika email kosong atau hanya spasi", async () => {
      await expect(
        userRepository.createUser({
          name: "Test User",
          email: "",
          password: "Password123!",
        })
      ).rejects.toThrow(CommonError);

      await expect(
        userRepository.createUser({
          name: "Test User",
          email: "   ",
          password: "Password123!",
        })
      ).rejects.toThrow(CommonError);

      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });
  });

  describe("update allowlist", () => {
    it("menolak perubahan email melalui repository profil user", async () => {
      await expect(
        userRepository.update("u-1", { email: "attacker@example.com" })
      ).rejects.toThrow(CommonError);

      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it("menolak field sensitif seperti userStatus dan isSuperAdmin", async () => {
      await expect(
        userRepository.update("u-1", { userStatus: "SUSPENDED" })
      ).rejects.toThrow(CommonError);

      await expect(
        userRepository.update("u-1", { isSuperAdmin: true })
      ).rejects.toThrow(CommonError);

      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it("mengizinkan field profil dan company", async () => {
      mockPrisma.user.update.mockImplementation(({ data }) => Promise.resolve({ id: "u-1", ...data }));

      const result = await userRepository.update("u-1", {
        name: "Nama Baru",
        company: "PT Contoh",
        address: "Jl. Contoh 1",
      });

      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "u-1" },
          data: expect.objectContaining({
            name: "Nama Baru",
            company: "PT Contoh",
            address: "Jl. Contoh 1",
          }),
        })
      );
      expect(result.company).toBe("PT Contoh");
    });

    it("mengizinkan profilePictureUrl dan tourProgress untuk jalur internal", async () => {
      mockPrisma.user.update.mockImplementation(({ data }) => Promise.resolve({ id: "u-1", ...data }));

      await userRepository.update("u-1", {
        profilePictureUrl: "u-1/avatar.webp",
        tourProgress: { dashboard_intro: true },
      });

      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            profilePictureUrl: "u-1/avatar.webp",
            tourProgress: { dashboard_intro: true },
          }),
        })
      );
    });
  });

  describe("findById projection", () => {
    it("memilih company dan tourProgress agar kontrak profil konsisten", async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: "u-1" });

      await userRepository.findById("u-1");

      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "u-1" },
          select: expect.objectContaining({
            company: true,
            tourProgress: true,
          }),
        })
      );
    });
  });
});
