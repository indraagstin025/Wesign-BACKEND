import { jest } from "@jest/globals";
import { GroupService } from "../../src/services/groupService.js";
import GroupError from "../../src/errors/GroupError.js";
import CommonError from "../../src/errors/CommonError.js";
import { USER_QUOTAS } from "../../src/config/constants.js";
import DocumentError from "../../src/errors/DocumentError.js";

describe("GroupService", () => {
  let groupService;

  // Mocks for repositories and services
  let mockGroupRepository;
  let mockGroupMemberRepository;
  let mockGroupInvitationRepository;
  let mockDocumentRepository;
  let mockFileStorage;
  let mockGroupDocumentSignerRepository;
  let mockVersionRepository;
  let mockPdfService;
  let mockGroupSignatureRepository;
  let mockIo;
  let mockUserService;

  beforeEach(() => {
    // 1. Setup Mocks
    mockGroupRepository = {
      createWithAdmin: jest.fn(),
      countByAdminId: jest.fn(),
      findById: jest.fn(),
      update: jest.fn(),
      deleteById: jest.fn(),
      prisma: {}, // Dummy object if needed
    };

    mockGroupMemberRepository = {
      findByGroupAndUser: jest.fn(),
      countByGroupId: jest.fn(),
      createFromInvitation: jest.fn(),
      deleteById: jest.fn(),
      findAllByUserId: jest.fn(),
    };

    mockGroupInvitationRepository = {
      create: jest.fn(),
      findByToken: jest.fn(),
    };

    mockDocumentRepository = {
      findById: jest.fn(),
      countByGroupId: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn(),
      createGroupDocument: jest.fn(),
      deleteById: jest.fn(),
    };

    mockFileStorage = {
      uploadDocument: jest.fn(),
    };

    mockGroupDocumentSignerRepository = {
      createSigners: jest.fn(),
      deleteDrafts: jest.fn(),
      deletePendingSignersByGroupAndUser: jest.fn(),
      deleteSpecificSigner: jest.fn(),
      deleteByDocumentId: jest.fn(),
      countPendingSigners: jest.fn(),
    };

    mockVersionRepository = {
      countByDocumentId: jest.fn(),
      create: jest.fn(),
    };

    mockPdfService = {
      generateSignedPdf: jest.fn(),
    };

    mockGroupSignatureRepository = {
      deleteDrafts: jest.fn(),
      findAllByVersionId: jest.fn(),
      update: jest.fn(),
    };

    // Mock Socket.IO (Chaining: io.to().emit())
    mockIo = {
      to: jest.fn().mockReturnThis(),
      emit: jest.fn(),
    };

    // Mock UserService
    mockUserService = {
      isUserPremium: jest.fn(),
    };

    // 2. Instantiate Service
    groupService = new GroupService(
      mockGroupRepository,
      mockGroupMemberRepository,
      mockGroupInvitationRepository,
      mockIo,
      mockUserService,
      mockGroupDocumentSignerRepository
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ==========================================================================
  // CONSTRUCTOR
  // ==========================================================================
  describe("constructor", () => {
    it("Harus melempar error jika dependensi tidak lengkap", () => {
      expect(() => new GroupService(null, mockGroupMemberRepository)).toThrow("Dependensi untuk GroupService tidak lengkap.");
    });

    it("Harus berhasil membuat instance jika semua dependensi ada", () => {
      expect(groupService).toBeInstanceOf(GroupService);
    });
  });

  // ==========================================================================
  // CREATE GROUP
  // ==========================================================================
  describe("createGroup", () => {
    it("Harus throw error jika nama grup kosong", async () => {
      await expect(groupService.createGroup("admin-1", "")).rejects.toThrow(GroupError);
    });

    it("Harus throw error jika nama grup hanya whitespace", async () => {
      await expect(groupService.createGroup("admin-1", "   ")).rejects.toThrow(GroupError);
    });

    it("Harus throw error jika user mencapai limit grup", async () => {
      mockGroupRepository.countByAdminId.mockResolvedValue(USER_QUOTAS.MAX_OWNED_GROUPS);

      await expect(groupService.createGroup("admin-1", "My Group")).rejects.toThrow(CommonError);
      expect(mockGroupRepository.createWithAdmin).not.toHaveBeenCalled();
    });

    it("Harus throw error jika user PREMIUM mencapai limit grup (10)", async () => {
      mockUserService.isUserPremium.mockResolvedValue(true);
      mockGroupRepository.countByAdminId.mockResolvedValue(10);

      await expect(groupService.createGroup("admin-1", "My Group")).rejects.toThrow(CommonError);
    });

    it("Harus berhasil membuat grup jika user FREE belum mencapai limit", async () => {
      mockUserService.isUserPremium.mockResolvedValue(false);
      mockGroupRepository.countByAdminId.mockResolvedValue(0);
      mockGroupRepository.createWithAdmin.mockResolvedValue({ id: 1, name: "My Group" });

      const result = await groupService.createGroup("admin-1", "My Group");

      expect(result).toEqual({ id: 1, name: "My Group" });
    });

    it("Harus berhasil membuat grup jika user PREMIUM (limit 10)", async () => {
      mockUserService.isUserPremium.mockResolvedValue(true);
      mockGroupRepository.countByAdminId.mockResolvedValue(5); // Masih di bawah 10
      mockGroupRepository.createWithAdmin.mockResolvedValue({ id: 2, name: "Premium Group" });

      const result = await groupService.createGroup("admin-1", "Premium Group");

      expect(result).toEqual({ id: 2, name: "Premium Group" });
    });

    it("Harus throw error jika database gagal saat create", async () => {
      mockUserService.isUserPremium.mockResolvedValue(false);
      mockGroupRepository.countByAdminId.mockResolvedValue(0);
      mockGroupRepository.createWithAdmin.mockRejectedValue(new Error("DB Connection Failed"));

      await expect(groupService.createGroup("admin-1", "My Group")).rejects.toThrow("DB Connection Failed");
    });
  });

  // ==========================================================================
  // GET GROUP BY ID
  // ==========================================================================
  describe("getGroupById", () => {
    it("Harus throw UnauthorizedAccess jika user bukan anggota", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      await expect(groupService.getGroupById(1, "user-1")).rejects.toThrow(GroupError);
    });

    it("Harus throw NotFound jika grup tidak ditemukan di repo", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ id: "member-1" });
      mockGroupRepository.findById.mockResolvedValue(null);

      await expect(groupService.getGroupById(999, "user-1")).rejects.toThrow(GroupError);
    });

    it("Harus mengembalikan data grup jika valid", async () => {
      const mockGroup = { id: 1, name: "Test Group" };
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ id: "member-1" });
      mockGroupRepository.findById.mockResolvedValue(mockGroup);

      const result = await groupService.getGroupById(1, "user-1");
      expect(result).toEqual(mockGroup);
    });
  });

  // ==========================================================================
  // CREATE INVITATION
  // ==========================================================================
  describe("createInvitation", () => {
    it("Harus throw UnauthorizedAccess jika inviter bukan admin_group", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "member" });

      await expect(groupService.createInvitation(1, "user-1", "member")).rejects.toThrow(GroupError);
    });

    it("Harus throw Forbidden jika kapasitas anggota penuh", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "admin_group" });
      mockGroupRepository.findById.mockResolvedValue({ adminId: "owner-id" });
      mockGroupMemberRepository.countByGroupId.mockResolvedValue(USER_QUOTAS.MAX_MEMBERS_PER_GROUP);

      await expect(groupService.createInvitation(1, "user-1", "member")).rejects.toThrow(CommonError);
    });

    it("Harus berhasil membuat undangan jika semua valid", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "admin_group" });
      mockGroupRepository.findById.mockResolvedValue({ adminId: "owner-1" });
      mockUserService.isUserPremium.mockResolvedValue(true); // Owner Premium
      mockGroupInvitationRepository.create.mockResolvedValue({ token: "abc-123" });

      const result = await groupService.createInvitation(1, "user-1", "member");
      expect(result).toHaveProperty("token", "abc-123");
    });
  });

  // ==========================================================================
  // ACCEPT INVITATION
  // ==========================================================================
  describe("acceptInvitation", () => {
    const mockToken = "valid-token";
    const mockInvitation = { groupId: 1, status: "active", expiresAt: new Date(Date.now() + 10000) };

    it("Harus throw InvalidInvitation jika token tidak ditemukan", async () => {
      mockGroupInvitationRepository.findByToken.mockResolvedValue(null);
      await expect(groupService.acceptInvitation("invalid", "user-2")).rejects.toThrow(GroupError);
    });

    it("Harus throw AlreadyMember jika user sudah ada di grup", async () => {
      mockGroupInvitationRepository.findByToken.mockResolvedValue(mockInvitation);
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ id: "existing" });

      await expect(groupService.acceptInvitation(mockToken, "user-2")).rejects.toThrow(GroupError);
    });

    it("Harus throw Forbidden jika grup penuh saat accept (Race Condition check)", async () => {
      const mockToken = "race-token";
      mockGroupInvitationRepository.findByToken.mockResolvedValue({
        groupId: 1, inviterId: "user-1", token: mockToken, status: "active", expiresAt: new Date(Date.now() + 10000)
      });
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);
      mockGroupRepository.findById.mockResolvedValue({ adminId: "owner-free" });
      mockGroupMemberRepository.countByGroupId.mockResolvedValue(USER_QUOTAS.MAX_MEMBERS_PER_GROUP); // Sudah penuh

      await expect(groupService.acceptInvitation(mockToken, "user-2")).rejects.toThrow(CommonError);
    });

    it("Harus throw InvalidInvitation jika status bukan active", async () => {
      const expiredInvitation = { groupId: 1, status: "used", expiresAt: new Date(Date.now() + 10000) };
      mockGroupInvitationRepository.findByToken.mockResolvedValue(expiredInvitation);
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);
      mockGroupRepository.findById.mockResolvedValue({ adminId: "owner-premium" });
      mockUserService.isUserPremium.mockResolvedValue(true);

      await expect(groupService.acceptInvitation(mockToken, "user-2")).rejects.toThrow(GroupError);
      await expect(groupService.acceptInvitation(mockToken, "user-2")).rejects.toThrow(/kedaluwarsa/);
    });

    it("Harus throw InvalidInvitation jika undangan sudah expired", async () => {
      const expiredInvitation = { groupId: 1, status: "active", expiresAt: new Date(Date.now() - 10000) }; // Past date
      mockGroupInvitationRepository.findByToken.mockResolvedValue(expiredInvitation);
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);
      mockGroupRepository.findById.mockResolvedValue({ adminId: "owner-premium" });
      mockUserService.isUserPremium.mockResolvedValue(true);

      await expect(groupService.acceptInvitation(mockToken, "user-2")).rejects.toThrow(GroupError);
    });

    it("Harus throw error jika createFromInvitation gagal", async () => {
      const mockToken = "fail-token";
      mockGroupInvitationRepository.findByToken.mockResolvedValue({
        groupId: 1, inviterId: "user-1", token: mockToken, status: "active", expiresAt: new Date(Date.now() + 10000)
      });
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);
      mockGroupRepository.findById.mockResolvedValue({ adminId: "owner-premium" });
      mockGroupMemberRepository.createFromInvitation.mockRejectedValue(new Error("DB Error"));

      await expect(groupService.acceptInvitation(mockToken, "user-2")).rejects.toThrow("DB Error");
    });

    it("Harus berhasil join dan emit socket event", async () => {
      mockGroupInvitationRepository.findByToken.mockResolvedValue(mockInvitation);
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null); // Belum member
      mockGroupRepository.findById.mockResolvedValue({ adminId: "owner-premium" });
      mockUserService.isUserPremium.mockResolvedValue(true);

      mockGroupMemberRepository.createFromInvitation.mockResolvedValue({ id: "new-mem" });
      // Mock full member data return
      mockGroupMemberRepository.findByGroupAndUser.mockReturnValueOnce(null).mockReturnValueOnce({ user: { name: "Budi" } });

      await groupService.acceptInvitation(mockToken, "user-2");

      expect(mockGroupMemberRepository.createFromInvitation).toHaveBeenCalled();
      expect(mockIo.to).toHaveBeenCalledWith("group_1");
      expect(mockIo.emit).toHaveBeenCalledWith("group_member_update", expect.anything());
    });

    it("Harus berhasil join tanpa socket jika io tidak ada", async () => {
      // Create service tanpa io
      const serviceNoIo = new GroupService(
        mockGroupRepository,
        mockGroupMemberRepository,
        mockGroupInvitationRepository,
        mockDocumentRepository,
        mockFileStorage,
        mockGroupDocumentSignerRepository,
        mockVersionRepository,
        mockPdfService,
        mockGroupSignatureRepository,
        null, // No IO
        mockUserService
      );

      mockGroupInvitationRepository.findByToken.mockResolvedValue(mockInvitation);
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);
      mockGroupRepository.findById.mockResolvedValue({ adminId: "owner-premium" });
      mockUserService.isUserPremium.mockResolvedValue(true);
      mockGroupMemberRepository.createFromInvitation.mockResolvedValue({ id: "new-mem" });

      const result = await serviceNoIo.acceptInvitation(mockToken, "user-2");
      expect(result).toEqual({ id: "new-mem" });
    });
  });

  // ==========================================================================
  // ASSIGN DOCUMENT TO GROUP
  // ==========================================================================
  describe("updateGroup", () => {
    it("Harus throw UnauthorizedAccess jika user bukan anggota", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      await expect(groupService.updateGroup(1, "user-1", "New Name")).rejects.toThrow(GroupError);
    });

    it("Harus throw UnauthorizedAccess jika user bukan admin_group", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "member" });

      await expect(groupService.updateGroup(1, "user-1", "New Name")).rejects.toThrow(GroupError);
    });

    it("Harus berhasil update nama grup dan emit socket event", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "admin_group" });
      mockGroupRepository.update.mockResolvedValue({ id: 1, name: "New Name" });

      const result = await groupService.updateGroup(1, "admin-1", "New Name");

      expect(mockGroupRepository.update).toHaveBeenCalledWith(1, { name: "New Name" });
      expect(mockIo.emit).toHaveBeenCalledWith("group_info_update", expect.objectContaining({ action: "update_info" }));
      expect(result).toEqual({ id: 1, name: "New Name" });
    });

    it("Harus berhasil update tanpa socket jika io tidak ada", async () => {
      const serviceNoIo = new GroupService(
        mockGroupRepository,
        mockGroupMemberRepository,
        mockGroupInvitationRepository,
        null,
        mockUserService,
        mockGroupDocumentSignerRepository
      );

      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "admin_group" });
      mockGroupRepository.update.mockResolvedValue({ id: 1, name: "New Name" });

      const result = await serviceNoIo.updateGroup(1, "admin-1", "New Name");
      expect(result).toEqual({ id: 1, name: "New Name" });
    });
  });

  // ==========================================================================
  // DELETE GROUP
  // ==========================================================================
  describe("deleteGroup", () => {
    it("Harus throw NotFound jika grup tidak ditemukan", async () => {
      mockGroupRepository.findById.mockResolvedValue(null);

      await expect(groupService.deleteGroup(1, "user-1")).rejects.toThrow(GroupError);
    });

    it("Harus throw UnauthorizedAccess jika user bukan owner grup", async () => {
      mockGroupRepository.findById.mockResolvedValue({ id: 1, adminId: "real-owner" });

      await expect(groupService.deleteGroup(1, "other-user")).rejects.toThrow(GroupError);
    });

    it("Harus berhasil menghapus grup jika user adalah owner", async () => {
      mockGroupRepository.findById.mockResolvedValue({ id: 1, adminId: "owner-1" });
      mockGroupRepository.deleteById.mockResolvedValue(true);

      await groupService.deleteGroup(1, "owner-1");

      expect(mockGroupRepository.deleteById).toHaveBeenCalledWith(1);
    });
  });

  // ==========================================================================
  // GET ALL USER GROUPS
  // ==========================================================================
  describe("getAllUserGroups", () => {
    it("Harus mengembalikan array kosong jika user tidak punya grup", async () => {
      mockGroupMemberRepository.findAllByUserId.mockResolvedValue([]);

      const result = await groupService.getAllUserGroups("user-1");

      expect(result).toEqual([]);
    });

    it("Harus mengembalikan daftar grup dengan info lengkap", async () => {
      mockGroupMemberRepository.findAllByUserId.mockResolvedValue([
        {
          group: {
            id: 1,
            name: "Group A",
            _count: { documents: 5, members: 3 },
            admin: { userStatus: "PREMIUM" },
          },
        },
        {
          group: {
            id: 2,
            name: "Group B",
            _count: { documents: 0, members: 1 },
            admin: { userStatus: "FREE" },
          },
        },
      ]);

      const result = await groupService.getAllUserGroups("user-1");

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        id: 1,
        name: "Group A",
        docs_count: 5,
        members_count: 3,
        adminStatus: "PREMIUM",
      });
      expect(result[1]).toEqual({
        id: 2,
        name: "Group B",
        docs_count: 0,
        members_count: 1,
        adminStatus: "FREE",
      });
    });

    it("Harus filter membership tanpa group (null)", async () => {
      mockGroupMemberRepository.findAllByUserId.mockResolvedValue([
        { group: null }, // Invalid/deleted group
        {
          group: {
            id: 1,
            name: "Valid Group",
            _count: { documents: 1, members: 2 },
            admin: { userStatus: "FREE" },
          },
        },
      ]);

      const result = await groupService.getAllUserGroups("user-1");

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe("Valid Group");
    });

    it("Harus handle missing _count dengan default 0", async () => {
      mockGroupMemberRepository.findAllByUserId.mockResolvedValue([
        {
          group: {
            id: 1,
            name: "Group No Count",
            admin: { userStatus: "FREE" },
          },
        },
      ]);

      const result = await groupService.getAllUserGroups("user-1");

      expect(result[0].docs_count).toBe(0);
      expect(result[0].members_count).toBe(0);
    });

    it("Harus handle missing admin dengan default FREE", async () => {
      mockGroupMemberRepository.findAllByUserId.mockResolvedValue([
        {
          group: {
            id: 1,
            name: "Group No Admin",
            _count: { documents: 1, members: 1 },
          },
        },
      ]);

      const result = await groupService.getAllUserGroups("user-1");

      expect(result[0].adminStatus).toBe("FREE");
    });
  });
});
