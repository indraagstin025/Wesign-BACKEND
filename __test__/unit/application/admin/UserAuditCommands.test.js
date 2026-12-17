import { jest } from "@jest/globals";
import UpdateUser from "../../../../src/application/admin/commands/UpdateUser.js";
import DeleteUser from "../../../../src/application/admin/commands/DeleteUser.js";
import UpdateReportStatus from "../../../../src/application/admin/commands/UpdateReportStatus.js";

const req = { headers: { "user-agent": "jest" } };

describe("admin user commands - audit dan cleanup", () => {
  it("mencatat diff UPDATE_USER tanpa menyimpan password atau hash", async () => {
    const adminRepository = {
      findUserById: jest.fn().mockResolvedValue({
        id: "u-1",
        name: "Nama Lama",
        email: "old@example.com",
        userStatus: "ACTIVE",
        isSuperAdmin: false,
      }),
      updateUserById: jest.fn().mockImplementation((id, data) =>
        Promise.resolve({
          id,
          ...data,
          password: "$2b$12$hash-tidak-boleh-audit",
        }),
      ),
      revokeAllUserSessions: jest.fn().mockResolvedValue(undefined),
    };
    const auditService = { log: jest.fn().mockResolvedValue(undefined) };
    const useCase = new UpdateUser(adminRepository, auditService);

    await useCase.execute(
      "u-1",
      { name: "Nama Baru", password: "Rahasia123!", userStatus: "SUSPENDED" },
      "admin-1",
      req,
    );

    expect(adminRepository.revokeAllUserSessions).toHaveBeenCalledWith("u-1");
    const [, actorId, targetId, , , options] = auditService.log.mock.calls[0];
    expect(actorId).toBe("admin-1");
    expect(targetId).toBe("u-1");
    expect(options.targetType).toBe("USER");
    expect(options.previousData).toMatchObject({ name: "Nama Lama" });
    expect(options.newData).toMatchObject({
      name: "Nama Baru",
      userStatus: "SUSPENDED",
      passwordChanged: true,
    });
    expect(options.newData.password).toBeUndefined();
    expect(JSON.stringify(options)).not.toContain("hash-tidak-boleh-audit");
  });

  it("tidak menulis password kosong dan tidak mencabut sesi", async () => {
    const adminRepository = {
      findUserById: jest.fn().mockResolvedValue({ id: "u-1", name: "Nama" }),
      updateUserById: jest.fn().mockResolvedValue({ id: "u-1", name: "Nama" }),
      revokeAllUserSessions: jest.fn(),
    };
    const auditService = { log: jest.fn().mockResolvedValue(undefined) };
    const useCase = new UpdateUser(adminRepository, auditService);

    await useCase.execute("u-1", { name: "Nama", password: "" }, "admin-1", req);

    expect(adminRepository.updateUserById).toHaveBeenCalledWith("u-1", { name: "Nama" });
    expect(adminRepository.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it("membersihkan baris dan objek avatar lalu mencatat hasilnya", async () => {
    const adminRepository = {
      findUserAvatarPaths: jest
        .fn()
        .mockResolvedValue(["u-1/a.webp", "u-1/b.webp"]),
      deleteUserById: jest.fn().mockResolvedValue({ id: "u-1" }),
      purgeUserProfilePictures: jest.fn().mockResolvedValue(2),
    };
    const avatarStorage = { deleteFile: jest.fn().mockResolvedValue(undefined) };
    const auditService = { log: jest.fn().mockResolvedValue(undefined) };
    const useCase = new DeleteUser(adminRepository, auditService, avatarStorage);

    await useCase.execute("u-1", "admin-1", req);

    expect(avatarStorage.deleteFile).toHaveBeenCalledTimes(2);
    expect(avatarStorage.deleteFile).toHaveBeenCalledWith("u-1/a.webp");
    expect(avatarStorage.deleteFile).toHaveBeenCalledWith("u-1/b.webp");
    expect(auditService.log).toHaveBeenCalledWith(
      "DELETE_USER",
      "admin-1",
      "u-1",
      expect.any(String),
      req,
      expect.objectContaining({
        targetType: "USER",
        newData: expect.objectContaining({
          avatarRowsPurged: 2,
          avatarObjectsDeleted: 2,
          avatarCleanupFailed: false,
        }),
      }),
    );
  });

  it("mencatat perubahan status laporan dengan status lama dan baru", async () => {
    const adminRepository = {
      findReportById: jest.fn().mockResolvedValue({
        id: "r-1",
        status: "PENDING",
        userId: "u-1",
      }),
      updateReportStatus: jest
        .fn()
        .mockResolvedValue({ id: "r-1", status: "RESOLVED" }),
    };
    const auditService = { log: jest.fn().mockResolvedValue(undefined) };
    const useCase = new UpdateReportStatus(adminRepository, auditService);

    await useCase.execute("admin-1", "r-1", "RESOLVED", req);

    expect(auditService.log).toHaveBeenCalledWith(
      "RESOLVE_USER_REPORT",
      "admin-1",
      "u-1",
      expect.any(String),
      req,
      expect.objectContaining({
        targetType: "USER",
        previousData: { reportId: "r-1", status: "PENDING" },
        newData: { reportId: "r-1", status: "RESOLVED" },
      }),
    );
  });

  it("menolak status laporan yang tidak valid sebelum menyentuh database", async () => {
    const adminRepository = {
      findReportById: jest.fn(),
      updateReportStatus: jest.fn(),
    };
    const useCase = new UpdateReportStatus(adminRepository, { log: jest.fn() });

    await expect(
      useCase.execute("admin-1", "r-1", "DONE", req),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(adminRepository.findReportById).not.toHaveBeenCalled();
    expect(adminRepository.updateReportStatus).not.toHaveBeenCalled();
  });
});
