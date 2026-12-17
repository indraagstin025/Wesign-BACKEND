import { jest } from "@jest/globals";
import { AdminUseCases } from "../../../../src/application/admin/AdminUseCases.js";
import AdminError from "../../../../src/errors/AdminError.js";
import CommonError from "../../../../src/errors/CommonError.js";

describe("AdminUseCases & PA-01 Security Controls", () => {
  let adminRepository;
  let auditService;
  let fileStorage;
  let avatarStorage;
  let useCases;

  const adminId = "admin-1111";
  const targetUserId = "user-2222";
  const docId = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    adminRepository = {
      findUserById: jest.fn(),
      countActiveSuperAdmins: jest.fn(),
      findUserAvatarPaths: jest.fn().mockResolvedValue([]),
      deleteUserById: jest.fn().mockResolvedValue({ id: targetUserId }),
      purgeUserProfilePictures: jest.fn().mockResolvedValue(0),
      findAllUsers: jest.fn().mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 50, totalPages: 0 } }),
      createUser: jest.fn(),
      updateUserById: jest.fn(),
      revokeAllUserSessions: jest.fn().mockResolvedValue({ count: 1 }),
      forceDeleteDocument: jest.fn().mockResolvedValue({ success: true, fileUrls: ["docs/a.pdf"] }),
      restoreDocument: jest.fn().mockResolvedValue({ id: docId, userId: targetUserId, deletedAt: null }),
      hardDeleteDocument: jest.fn().mockResolvedValue({ success: true, fileKeys: ["docs/v1.pdf", "docs/v2.pdf"] }),
      findAllDocuments: jest.fn().mockResolvedValue({ data: [], meta: {} }),
      getDeletedDocuments: jest.fn(),
      findDeletedDocuments: jest.fn().mockResolvedValue({ data: [], meta: {} }),
      findAllReports: jest.fn(),
      findReportById: jest.fn(),
      updateReportStatus: jest.fn(),
      getSystemStats: jest.fn(),
      getTrafficStats: jest.fn(),
      getTrendsStats: jest.fn(),
    };
    auditService = {
      log: jest.fn().mockResolvedValue(true),
      getAllLogs: jest.fn().mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 10, totalPages: 0 } }),
    };
    fileStorage = {
      deleteFile: jest.fn().mockResolvedValue(true),
    };
    avatarStorage = {
      deleteFile: jest.fn().mockResolvedValue(true),
    };

    useCases = new AdminUseCases(adminRepository, auditService, fileStorage, avatarStorage);
  });

  it("deleteUser menolak self-delete oleh admin sendiri", async () => {
    await expect(useCases.deleteUser(adminId, adminId, {})).rejects.toThrow(AdminError);
    expect(adminRepository.deleteUserById).not.toHaveBeenCalled();
  });

  it("deleteUser menolak penghapusan super admin aktif terakhir (PA-01)", async () => {
    adminRepository.findUserById.mockResolvedValue({ id: targetUserId, isSuperAdmin: true });
    adminRepository.countActiveSuperAdmins.mockResolvedValue(0);

    await expect(useCases.deleteUser(targetUserId, adminId, {})).rejects.toThrow(
      "super admin aktif terakhir"
    );
    expect(adminRepository.deleteUserById).not.toHaveBeenCalled();
  });

  it("updateUser menolak demosi isSuperAdmin=false pada super admin aktif terakhir", async () => {
    adminRepository.findUserById.mockResolvedValue({ id: targetUserId, isSuperAdmin: true, userStatus: "ACTIVE" });
    adminRepository.countActiveSuperAdmins.mockResolvedValue(0);

    await expect(
      useCases.updateUser(targetUserId, { isSuperAdmin: false }, adminId, {})
    ).rejects.toThrow(CommonError);
    expect(adminRepository.updateUserById).not.toHaveBeenCalled();
  });

  it("forceDeleteDocument meneruskan (adminId, documentId, reason, req) secara tepat", async () => {
    const fakeReq = { ip: "127.0.0.1" };
    await useCases.forceDeleteDocument(adminId, docId, "Konten melanggar kebijakan", fakeReq);

    expect(adminRepository.forceDeleteDocument).toHaveBeenCalledWith(docId);
    expect(fileStorage.deleteFile).toHaveBeenCalledWith("docs/a.pdf");
    expect(auditService.log).toHaveBeenCalledWith(
      "FORCE_DELETE_DOCUMENT",
      adminId,
      docId,
      expect.stringContaining("Konten melanggar kebijakan"),
      fakeReq,
    );
  });

  it("permanentDeleteDocument membersihkan file storage dan menulis audit log HARD_DELETE_DOCUMENT", async () => {
    const fakeReq = { ip: "127.0.0.1" };
    await useCases.permanentDeleteDocument(adminId, docId, fakeReq);

    expect(adminRepository.hardDeleteDocument).toHaveBeenCalledWith(docId);
    expect(fileStorage.deleteFile).toHaveBeenCalledTimes(2);
    expect(fileStorage.deleteFile).toHaveBeenCalledWith("docs/v1.pdf");
    expect(fileStorage.deleteFile).toHaveBeenCalledWith("docs/v2.pdf");
    expect(auditService.log).toHaveBeenCalledWith(
      "HARD_DELETE_DOCUMENT",
      adminId,
      docId,
      expect.stringContaining("2 file"),
      fakeReq,
      { targetType: "DOCUMENT" },
    );
  });

  it("createNewUser memfilter payload dan menulis audit log CREATE_USER", async () => {
    adminRepository.createUser.mockResolvedValue({
      id: "new-u-1",
      email: "baru@example.com",
      name: "User Baru",
      isSuperAdmin: false,
    });

    const res = await useCases.createNewUser(
      { email: "  BARU@example.com ", password: "Password!123", name: "User Baru", extraMaliciousField: true },
      adminId,
      {},
    );

    expect(res.password).toBeUndefined();
    expect(adminRepository.createUser).toHaveBeenCalledWith({
      email: "baru@example.com",
      password: "Password!123",
      name: "User Baru",
      isSuperAdmin: false,
    });
    expect(auditService.log).toHaveBeenCalledWith(
      "CREATE_USER",
      adminId,
      "new-u-1",
      expect.stringContaining("baru@example.com"),
      {},
      expect.objectContaining({ targetType: "USER" }),
    );
  });
});
