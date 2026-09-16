import { jest } from "@jest/globals";
import PrismaUserRepository from "../../../src/repository/prisma/PrismaUserRepository.js";
import CommonError from "../../../src/errors/CommonError.js";

describe("PrismaUserRepository — Email Handling & Validation", () => {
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

  describe("update", () => {
    it("menormalisasi email saat ada properti email dengan casing campuran", async () => {
      mockPrisma.user.update.mockImplementation(({ data }) => Promise.resolve({ id: "u-1", ...data }));

      const result = await userRepository.update("u-1", {
        email: "   Updated.Email@EXAMPLE.COM   ",
      });

      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "u-1" },
          data: expect.objectContaining({
            email: "updated.email@example.com",
          }),
        })
      );
      expect(result.email).toBe("updated.email@example.com");
    });

    it("menolak pembaruan jika properti email dikirimkan sebagai string kosong", async () => {
      await expect(
        userRepository.update("u-1", {
          email: "",
        })
      ).rejects.toThrow(CommonError);

      await expect(
        userRepository.update("u-1", {
          email: "   ",
        })
      ).rejects.toThrow(CommonError);

      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it("membiarkan update berjalan normal jika properti email tidak disertakan", async () => {
      mockPrisma.user.update.mockImplementation(({ data }) => Promise.resolve({ id: "u-1", ...data }));

      const result = await userRepository.update("u-1", {
        name: "Nama Baru Saja",
      });

      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "u-1" },
          data: expect.objectContaining({
            name: "Nama Baru Saja",
          }),
        })
      );
      expect(result.email).toBeUndefined();
    });
  });
});
