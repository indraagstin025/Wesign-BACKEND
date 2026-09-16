import { jest } from "@jest/globals";
import { PrismaAdminRepository } from "../../../src/repository/prisma/PrismaAdminRepository.js";
import CommonError from "../../../src/errors/CommonError.js";

describe("PrismaAdminRepository — Email Handling & Validation", () => {
  let mockPrisma;
  let adminRepository;

  beforeEach(() => {
    mockPrisma = {
      user: {
        create: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
      },
    };
    adminRepository = new PrismaAdminRepository(mockPrisma);
  });

  describe("createUser", () => {
    it("menormalisasi email menjadi lowercase dan trim saat admin membuat user baru", async () => {
      mockPrisma.user.create.mockImplementation(({ data }) => Promise.resolve({ id: "admin-u-1", ...data }));

      const result = await adminRepository.createUser({
        email: "   Admin.Staff@PERUSAHAAN.COM   ",
        password: "SecretPassword123!",
        name: "Admin Staff",
        isSuperAdmin: false,
      });

      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: "admin.staff@perusahaan.com",
            name: "Admin Staff",
          }),
        })
      );
      expect(result.email).toBe("admin.staff@perusahaan.com");
    });

    it("menolak pembuatan user jika email kosong atau hanya spasi", async () => {
      await expect(
        adminRepository.createUser({
          email: "",
          password: "SecretPassword123!",
          name: "Admin Staff",
        })
      ).rejects.toThrow(CommonError);

      await expect(
        adminRepository.createUser({
          email: "   ",
          password: "SecretPassword123!",
          name: "Admin Staff",
        })
      ).rejects.toThrow(CommonError);

      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });
  });

  describe("updateUserById", () => {
    it("menormalisasi email saat ada pembaruan email oleh admin", async () => {
      mockPrisma.user.update.mockImplementation(({ data }) => Promise.resolve({ id: "admin-u-1", ...data }));

      const result = await adminRepository.updateUserById("admin-u-1", {
        email: "   Staff.Updated@PERUSAHAAN.CO.ID   ",
      });

      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "admin-u-1" },
          data: expect.objectContaining({
            email: "staff.updated@perusahaan.co.id",
          }),
        })
      );
      expect(result.email).toBe("staff.updated@perusahaan.co.id");
    });

    it("menolak pembaruan jika properti email dikirimkan sebagai string kosong", async () => {
      await expect(
        adminRepository.updateUserById("admin-u-1", {
          email: "",
        })
      ).rejects.toThrow(CommonError);

      await expect(
        adminRepository.updateUserById("admin-u-1", {
          email: "   ",
        })
      ).rejects.toThrow(CommonError);

      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it("membiarkan update berjalan normal jika properti email tidak dikirimkan", async () => {
      mockPrisma.user.update.mockImplementation(({ data }) => Promise.resolve({ id: "admin-u-1", ...data }));

      const result = await adminRepository.updateUserById("admin-u-1", {
        name: "Nama Baru Admin",
      });

      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "admin-u-1" },
          data: expect.objectContaining({
            name: "Nama Baru Admin",
          }),
        })
      );
      expect(result.email).toBeUndefined();
    });
  });
});
