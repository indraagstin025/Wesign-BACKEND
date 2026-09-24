import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupMemberUseCases } from "../../../../src/application/group-management/GroupMemberUseCases.js";
import GroupError from "../../../../src/errors/GroupError.js";
import CommonError from "../../../../src/errors/CommonError.js";
import { USER_QUOTAS } from "../../../../src/config/constants.js";

describe("GroupMemberUseCases", () => {
  let useCases;
  let mockContext;

  const mockGroupId = 10;
  const mockAdminId = "user-admin-1";
  const mockTargetUserId = "user-member-2";
  const mockToken = "valid-token-hex-12345";

  beforeEach(() => {
    mockContext = {
      groupRepository: {
        findById: jest.fn(),
      },
      groupMemberRepository: {
        findByGroupAndUser: jest.fn(),
        countByGroupId: jest.fn(),
        createFromInvitation: jest.fn(),
        deleteById: jest.fn(),
      },
      groupInvitationRepository: {
        create: jest.fn(),
        findByToken: jest.fn(),
      },
      groupDocumentSignerRepository: {
        deletePendingSignersByGroupAndUser: jest.fn(),
      },
      io: {
        to: jest.fn().mockReturnThis(),
        emit: jest.fn(),
      },
      _emitToGroup: jest.fn(),
    };

    useCases = new GroupMemberUseCases(mockContext);
  });

  describe("createInvitation", () => {
    it("Happy Path: admin grup berhasil membuat link undangan grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });
      mockContext.groupMemberRepository.countByGroupId.mockResolvedValue(5);
      mockContext.groupInvitationRepository.create.mockImplementation(async (data) => ({
        id: 1,
        ...data,
      }));

      // Act
      const result = await useCases.createInvitation(mockGroupId, mockAdminId, "member");

      // Assert
      expect(result.groupId).toBe(mockGroupId);
      expect(result.inviterId).toBe(mockAdminId);
      expect(result.role).toBe("member");
      expect(result.status).toBe("active");
      expect(result.token).toBeDefined();
      expect(result.expiresAt).toBeInstanceOf(Date);
      expect(mockContext.groupInvitationRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: mockGroupId,
          inviterId: mockAdminId,
          role: "member",
          status: "active",
        })
      );
    });

    it("Negative Path: melempar UnauthorizedAccess jika pembuat undangan bukan admin grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: "member-biasa",
        role: "member",
      });

      // Act & Assert
      await expect(
        useCases.createInvitation(mockGroupId, "member-biasa", "member")
      ).rejects.toThrow("Hanya admin grup yang dapat membuat undangan.");
    });

    it("Negative Path: melempar Forbidden jika kapasitas anggota grup sudah penuh", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });
      mockContext.groupMemberRepository.countByGroupId.mockResolvedValue(
        USER_QUOTAS.MAX_MEMBERS_PER_GROUP
      );

      // Act & Assert
      await expect(
        useCases.createInvitation(mockGroupId, mockAdminId, "member")
      ).rejects.toThrow("Kapasitas anggota grup penuh.");
    });
  });

  describe("acceptInvitation", () => {
    it("Happy Path: user berhasil menerima undangan aktif dan bergabung ke grup", async () => {
      // Arrange
      const validInvitation = {
        id: 1,
        groupId: mockGroupId,
        token: mockToken,
        status: "active",
        expiresAt: new Date(Date.now() + 100000), // Masih berlaku
      };
      mockContext.groupInvitationRepository.findByToken.mockResolvedValue(validInvitation);
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce(null); // Belum jadi member
      mockContext.groupMemberRepository.countByGroupId.mockResolvedValue(3);

      const createdMember = { id: 99, groupId: mockGroupId, userId: "user-new", role: "member" };
      mockContext.groupMemberRepository.createFromInvitation.mockResolvedValue(createdMember);
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        ...createdMember,
        user: { name: "Budi" },
      });

      // Act
      const result = await useCases.acceptInvitation(mockToken, "user-new");

      // Assert
      expect(result).toEqual(createdMember);
      expect(mockContext.groupMemberRepository.createFromInvitation).toHaveBeenCalledWith(
        validInvitation,
        "user-new"
      );
      expect(mockContext._emitToGroup).toHaveBeenCalledWith(
        mockGroupId,
        "group_member_update",
        expect.objectContaining({
          action: "new_member",
          message: "Budi bergabung!",
        })
      );
    });

    it("Negative Path: melempar InvalidInvitation jika token tidak ditemukan", async () => {
      // Arrange
      mockContext.groupInvitationRepository.findByToken.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.acceptInvitation("invalid-token", "user-new")).rejects.toThrow(
        "Token tidak ditemukan."
      );
    });

    it("Negative Path: melempar AlreadyMember jika user sudah menjadi anggota grup", async () => {
      // Arrange
      mockContext.groupInvitationRepository.findByToken.mockResolvedValue({
        groupId: mockGroupId,
        token: mockToken,
      });
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: "user-existing",
      });

      // Act & Assert
      await expect(useCases.acceptInvitation(mockToken, "user-existing")).rejects.toThrow(
        GroupError
      );
    });

    it("Negative Path: melempar Forbidden jika kapasitas anggota grup sudah mencapai batas", async () => {
      // Arrange
      mockContext.groupInvitationRepository.findByToken.mockResolvedValue({
        groupId: mockGroupId,
        token: mockToken,
      });
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);
      mockContext.groupMemberRepository.countByGroupId.mockResolvedValue(
        USER_QUOTAS.MAX_MEMBERS_PER_GROUP
      );

      // Act & Assert
      await expect(useCases.acceptInvitation(mockToken, "user-new")).rejects.toThrow(
        "Grup sudah penuh."
      );
    });

    it("Negative Path: melempar InvalidInvitation jika status undangan bukan active atau sudah kedaluwarsa", async () => {
      // Arrange
      mockContext.groupInvitationRepository.findByToken.mockResolvedValue({
        groupId: mockGroupId,
        token: mockToken,
        status: "revoked",
        expiresAt: new Date(Date.now() + 100000),
      });
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);
      mockContext.groupMemberRepository.countByGroupId.mockResolvedValue(2);

      // Act & Assert
      await expect(useCases.acceptInvitation(mockToken, "user-new")).rejects.toThrow(
        "Undangan kedaluwarsa."
      );
    });
  });

  describe("removeMember", () => {
    it("Happy Path: admin berhasil mengeluarkan anggota dan membersihkan pending signer tasks", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        id: 55,
        groupId: mockGroupId,
        userId: mockTargetUserId,
        user: { name: "Siti" },
      });
      mockContext.groupRepository.findById.mockResolvedValue({
        id: mockGroupId,
        adminId: mockAdminId, // Pemiliknya adalah mockAdminId, bukan mockTargetUserId
      });
      mockContext.groupMemberRepository.deleteById.mockResolvedValue();
      mockContext.groupDocumentSignerRepository.deletePendingSignersByGroupAndUser.mockResolvedValue();

      // Act
      await useCases.removeMember(mockGroupId, mockAdminId, mockTargetUserId);

      // Assert
      expect(mockContext.groupMemberRepository.deleteById).toHaveBeenCalledWith(55);
      expect(
        mockContext.groupDocumentSignerRepository.deletePendingSignersByGroupAndUser
      ).toHaveBeenCalledWith(mockGroupId, mockTargetUserId);
      expect(mockContext._emitToGroup).toHaveBeenCalledWith(
        mockGroupId,
        "group_member_update",
        expect.objectContaining({
          action: "kicked",
          userId: mockTargetUserId,
          memberName: "Siti",
        })
      );
    });

    it("Negative Path: melempar UnauthorizedAccess jika yang mengeluarkan bukan admin grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        groupId: mockGroupId,
        userId: "member-biasa",
        role: "member",
      });

      // Act & Assert
      await expect(
        useCases.removeMember(mockGroupId, "member-biasa", mockTargetUserId)
      ).rejects.toThrow("Hanya admin yang bisa mengeluarkan anggota.");
    });

    it("Negative Path: melempar NotFound jika target anggota tidak ditemukan di grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce(null);

      // Act & Assert
      await expect(
        useCases.removeMember(mockGroupId, mockAdminId, "user-hantu")
      ).rejects.toThrow("Anggota tidak ditemukan.");
    });

    it("Negative Path: melempar BadRequest jika mencoba mengeluarkan pemilik utama grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        id: 1,
        userId: mockAdminId,
      });
      mockContext.groupRepository.findById.mockResolvedValue({
        id: mockGroupId,
        adminId: mockAdminId, // Pemilik
      });

      // Act & Assert
      await expect(
        useCases.removeMember(mockGroupId, mockAdminId, mockAdminId)
      ).rejects.toThrow("Tidak bisa mengeluarkan pemilik grup.");
    });

    it("Boundary Case: kegagalan cleanup pending signer tidak menggagalkan proses kick", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        id: 55,
        userId: mockTargetUserId,
      });
      mockContext.groupRepository.findById.mockResolvedValue({
        id: mockGroupId,
        adminId: mockAdminId,
      });
      mockContext.groupMemberRepository.deleteById.mockResolvedValue();
      mockContext.groupDocumentSignerRepository.deletePendingSignersByGroupAndUser.mockRejectedValue(
        new Error("Cleanup failed")
      );

      // Act & Assert: proses tidak melempar error
      await expect(
        useCases.removeMember(mockGroupId, mockAdminId, mockTargetUserId)
      ).resolves.not.toThrow();
      expect(mockContext.groupMemberRepository.deleteById).toHaveBeenCalledWith(55);
    });
  });
});
