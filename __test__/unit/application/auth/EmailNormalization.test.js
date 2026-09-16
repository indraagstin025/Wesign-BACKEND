import { jest } from "@jest/globals";
import CreateNewUser from "../../../../src/application/admin/commands/CreateNewUser.js";
import UpdateUser from "../../../../src/application/admin/commands/UpdateUser.js";

describe("Email Normalization across Application & Admin Boundaries", () => {
  describe("CreateNewUser Command", () => {
    it("menormalisasi email menjadi lowercase dan trim sebelum memanggil adminRepository", async () => {
      const mockAdminRepo = {
        createUser: jest.fn().mockImplementation((data) => Promise.resolve({ id: "user-1", ...data })),
      };
      const mockAuditService = {
        log: jest.fn().mockResolvedValue(undefined),
      };

      const command = new CreateNewUser(mockAdminRepo, mockAuditService);
      const inputData = {
        email: "   Admin.Karyawan@PERUSAHAAN.Co.ID   ",
        name: "Admin Karyawan",
        password: "SecretPassword123!",
      };

      const result = await command.execute(inputData, "admin-super-1", {});

      expect(mockAdminRepo.createUser).toHaveBeenCalledTimes(1);
      const passedData = mockAdminRepo.createUser.mock.calls[0][0];
      expect(passedData.email).toBe("admin.karyawan@perusahaan.co.id");
      expect(result.email).toBe("admin.karyawan@perusahaan.co.id");
    });
  });

  describe("UpdateUser Command", () => {
    it("menormalisasi email menjadi lowercase jika ada field email yang diperbarui", async () => {
      const mockAdminRepo = {
        updateUserById: jest.fn().mockImplementation((id, data) => Promise.resolve({ id, ...data })),
      };

      const command = new UpdateUser(mockAdminRepo);
      const updateData = {
        name: "Nama Baru",
        email: "   User.Baru@EXAMPLE.COM   ",
      };

      const result = await command.execute("user-123", updateData);

      expect(mockAdminRepo.updateUserById).toHaveBeenCalledTimes(1);
      const passedData = mockAdminRepo.updateUserById.mock.calls[0][1];
      expect(passedData.email).toBe("user.baru@example.com");
      expect(result.email).toBe("user.baru@example.com");
    });

    it("membiarkan payload tanpa email tidak terpengaruh jika email tidak disertakan", async () => {
      const mockAdminRepo = {
        updateUserById: jest.fn().mockImplementation((id, data) => Promise.resolve({ id, ...data })),
      };

      const command = new UpdateUser(mockAdminRepo);
      const updateData = {
        name: "Hanya Ganti Nama",
        phoneNumber: "081234567890",
      };

      await command.execute("user-123", updateData);

      expect(mockAdminRepo.updateUserById).toHaveBeenCalledTimes(1);
      const passedData = mockAdminRepo.updateUserById.mock.calls[0][1];
      expect(passedData.email).toBeUndefined();
    });
  });
});
