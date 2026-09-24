import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupAdminUseCases } from "../../../../src/application/group-management/GroupAdminUseCases.js";
import GroupError from "../../../../src/errors/GroupError.js";
import CommonError from "../../../../src/errors/CommonError.js";
import { USER_QUOTAS } from "../../../../src/config/constants.js";

describe("GroupAdminUseCases", () => {
  let useCases;
  let mockContext;

  const mockAdminId = "user-admin-1";
  const mockGroupId = 10;
  const mockGroupName = "Tim Engineering";

  beforeEach(() => {
    mockContext = {
      groupRepository: {
        countByAdminId: jest.fn(),
        createWithAdmin: jest.fn(),
        update: jest.fn(),
        findById: jest.fn(),
        deleteById: jest.fn(),
      },
      groupMemberRepository: {
        findByGroupAndUser: jest.fn(),
      },
      _emitToGroup: jest.fn(),
    };

    useCases = new GroupAdminUseCases(mockContext);
  });

  describe("createGroup", () => {
    it("Happy Path: berhasil membuat grup baru ketika masih dalam batas kuota", async () => {
      // Arrange
      const createdGroup = { id: mockGroupId, name: mockGroupName, adminId: mockAdminId };
      mockContext.groupRepository.countByAdminId.mockResolvedValue(1);
      mockContext.groupRepository.createWithAdmin.mockResolvedValue(createdGroup);

      // Act
      const result = await useCases.createGroup(mockAdminId, mockGroupName);

      // Assert
      expect(result).toEqual(createdGroup);
      expect(mockContext.groupRepository.countByAdminId).toHaveBeenCalledWith(mockAdminId);
      expect(mockContext.groupRepository.createWithAdmin).toHaveBeenCalledWith(mockAdminId, mockGroupName);
    });

    it("Negative Path: melempar BadRequest jika nama grup kosong atau hanya spasi", async () => {
      // Act & Assert
      await expect(useCases.createGroup(mockAdminId, "")).rejects.toThrow(
        "Nama grup tidak boleh kosong."
      );
      await expect(useCases.createGroup(mockAdminId, "   ")).rejects.toThrow(
        "Nama grup tidak boleh kosong."
      );
      expect(mockContext.groupRepository.createWithAdmin).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar Forbidden jika kuota kepemilikan grup telah mencapai batas maksimal", async () => {
      // Arrange
      mockContext.groupRepository.countByAdminId.mockResolvedValue(USER_QUOTAS.MAX_OWNED_GROUPS);

      // Act & Assert
      await expect(useCases.createGroup(mockAdminId, mockGroupName)).rejects.toThrow(
        "Batas jumlah grup tercapai."
      );
      expect(mockContext.groupRepository.createWithAdmin).not.toHaveBeenCalled();
    });
  });

  describe("updateGroup", () => {
    it("Happy Path: admin grup berhasil memperbarui nama grup dan memicu event notifikasi", async () => {
      // Arrange
      const updatedGroup = { id: mockGroupId, name: "Nama Baru" };
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });
      mockContext.groupRepository.update.mockResolvedValue(updatedGroup);

      // Act
      const result = await useCases.updateGroup(mockGroupId, mockAdminId, "Nama Baru");

      // Assert
      expect(result).toEqual(updatedGroup);
      expect(mockContext.groupRepository.update).toHaveBeenCalledWith(mockGroupId, { name: "Nama Baru" });
      expect(mockContext._emitToGroup).toHaveBeenCalledWith(
        mockGroupId,
        "group_info_update",
        expect.objectContaining({
          action: "update_info",
          group: updatedGroup,
        })
      );
    });

    it("Negative Path: melempar UnauthorizedAccess jika yang mengubah bukan admin_group", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: "user-member",
        role: "member", // Bukan admin
      });

      // Act & Assert
      await expect(useCases.updateGroup(mockGroupId, "user-member", "Nama Baru")).rejects.toThrow(
        "Hanya admin yang bisa mengubah ini."
      );
      expect(mockContext.groupRepository.update).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar UnauthorizedAccess jika user bukan anggota grup sama sekali", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.updateGroup(mockGroupId, "non-member", "Nama Baru")).rejects.toThrow(
        "Hanya admin yang bisa mengubah ini."
      );
    });
  });

  describe("deleteGroup", () => {
    it("Happy Path: pemilik grup utama (adminId) berhasil menghapus grup secara permanen", async () => {
      // Arrange
      mockContext.groupRepository.findById.mockResolvedValue({
        id: mockGroupId,
        adminId: mockAdminId,
      });
      mockContext.groupRepository.deleteById.mockResolvedValue();

      // Act
      await useCases.deleteGroup(mockGroupId, mockAdminId);

      // Assert
      expect(mockContext.groupRepository.deleteById).toHaveBeenCalledWith(mockGroupId);
    });

    it("Negative Path: melempar NotFound jika grup tidak ditemukan", async () => {
      // Arrange
      mockContext.groupRepository.findById.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.deleteGroup(mockGroupId, mockAdminId)).rejects.toThrow(GroupError);
      expect(mockContext.groupRepository.deleteById).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar UnauthorizedAccess jika user bukan pemilik utama grup", async () => {
      // Arrange
      mockContext.groupRepository.findById.mockResolvedValue({
        id: mockGroupId,
        adminId: mockAdminId, // Pemilik sebenarnya adalah mockAdminId
      });

      // Act & Assert
      await expect(useCases.deleteGroup(mockGroupId, "bukan-pemilik")).rejects.toThrow(
        "Hanya pemilik utama yang bisa menghapus grup."
      );
      expect(mockContext.groupRepository.deleteById).not.toHaveBeenCalled();
    });
  });
});
