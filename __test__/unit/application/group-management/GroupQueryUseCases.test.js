import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupQueryUseCases } from "../../../../src/application/group-management/GroupQueryUseCases.js";
import GroupError from "../../../../src/errors/GroupError.js";

describe("GroupQueryUseCases", () => {
  let useCases;
  let mockContext;

  const mockGroupId = 10;
  const mockUserId = "user-member-1";

  beforeEach(() => {
    mockContext = {
      groupRepository: {
        findSummaryById: jest.fn(),
        findById: jest.fn(),
        findDocumentsByGroupId: jest.fn(),
      },
      groupMemberRepository: {
        findByGroupAndUser: jest.fn(),
        findMembersByGroupId: jest.fn(),
        findAllByUserId: jest.fn(),
      },
    };

    useCases = new GroupQueryUseCases(mockContext);
  });

  describe("getGroupSummary", () => {
    it("Happy Path: berhasil mengembalikan ringkasan grup beserta viewerRole", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "admin_group",
      });
      mockContext.groupRepository.findSummaryById.mockResolvedValue({
        id: mockGroupId,
        name: "Divisi Keuangan",
        _count: { members: 5, documents: 12 },
      });

      // Act
      const result = await useCases.getGroupSummary(mockGroupId, mockUserId);

      // Assert
      expect(result).toEqual({
        id: mockGroupId,
        name: "Divisi Keuangan",
        members_count: 5,
        docs_count: 12,
        viewerRole: "admin_group",
      });
      expect(mockContext.groupRepository.findSummaryById).toHaveBeenCalledWith(mockGroupId);
    });

    it("Negative Path: melempar UnauthorizedAccess jika user bukan anggota grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.getGroupSummary(mockGroupId, "user-luar")).rejects.toThrow(
        "Anda bukan anggota grup ini."
      );
      expect(mockContext.groupRepository.findSummaryById).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar NotFound jika data grup tidak ditemukan", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });
      mockContext.groupRepository.findSummaryById.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.getGroupSummary(mockGroupId, mockUserId)).rejects.toThrow(GroupError);
    });
  });

  describe("getGroupMembers", () => {
    it("Happy Path: berhasil mengambil daftar anggota grup dengan paginasi", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });
      const membersResult = {
        members: [{ id: 1, userId: mockUserId, role: "member" }],
        meta: { total: 1, page: 1, limit: 20 },
      };
      mockContext.groupMemberRepository.findMembersByGroupId.mockResolvedValue(membersResult);

      // Act
      const result = await useCases.getGroupMembers(mockGroupId, mockUserId, { page: 1, limit: 20 });

      // Assert
      expect(result).toEqual(membersResult);
      expect(mockContext.groupMemberRepository.findMembersByGroupId).toHaveBeenCalledWith(
        mockGroupId,
        { page: 1, limit: 20, search: null }
      );
    });

    it("Negative Path: melempar UnauthorizedAccess jika user bukan anggota grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.getGroupMembers(mockGroupId, "user-asing", { page: 1, limit: 20 })
      ).rejects.toThrow("Anda bukan anggota grup ini.");
    });
  });

  describe("getGroupById", () => {
    it("Happy Path: berhasil mengambil detail lengkap grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });
      const groupDetail = { id: mockGroupId, name: "Grup A", admin: { name: "Admin" } };
      mockContext.groupRepository.findById.mockResolvedValue(groupDetail);

      // Act
      const result = await useCases.getGroupById(mockGroupId, mockUserId, {
        includeSignatureImages: true,
      });

      // Assert
      expect(result).toEqual(groupDetail);
      expect(mockContext.groupRepository.findById).toHaveBeenCalledWith(mockGroupId, {
        includeSignatureImages: true,
      });
    });

    it("Negative Path: melempar NotFound jika data grup tidak ditemukan", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });
      mockContext.groupRepository.findById.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.getGroupById(mockGroupId, mockUserId)).rejects.toThrow(GroupError);
    });
  });

  describe("getAllUserGroups", () => {
    it("Happy Path: berhasil memetakan seluruh grup yang diikuti oleh user", async () => {
      // Arrange
      const mockMemberships = [
        {
          group: {
            id: 1,
            name: "Grup 1",
            adminId: "owner-1",
            _count: { members: 4, documents: 10 },
            admin: { userStatus: "PREMIUM" },
          },
        },
      ];
      mockContext.groupMemberRepository.findAllByUserId.mockResolvedValue(mockMemberships);

      // Act
      const result = await useCases.getAllUserGroups(mockUserId);

      // Assert
      expect(result).toEqual([
        {
          id: 1,
          name: "Grup 1",
          docs_count: 10,
          members_count: 4,
          adminStatus: "PREMIUM",
          ownerId: "owner-1",
        },
      ]);
    });

    it("Boundary Case: mengembalikan array kosong jika user tidak memiliki grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findAllByUserId.mockResolvedValue([]);

      // Act
      const result = await useCases.getAllUserGroups(mockUserId);

      // Assert
      expect(result).toEqual([]);
    });
  });

  describe("getGroupDocuments", () => {
    it("Happy Path: berhasil mengambil daftar dokumen grup dengan paginasi dan filter", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });
      const docsResult = {
        documents: [{ id: "doc-1", title: "Laporan" }],
        meta: { total: 1, page: 1, limit: 5 },
      };
      mockContext.groupRepository.findDocumentsByGroupId.mockResolvedValue(docsResult);

      // Act
      const result = await useCases.getGroupDocuments(mockGroupId, mockUserId, {
        page: 1,
        limit: 5,
        status: "pending",
        sortBy: "newest",
      });

      // Assert
      expect(result).toEqual(docsResult);
      expect(mockContext.groupRepository.findDocumentsByGroupId).toHaveBeenCalledWith(
        mockGroupId,
        {
          page: 1,
          limit: 5,
          search: null,
          status: "pending",
          sortBy: "newest",
          includeSignatureImages: false,
        }
      );
    });

    it("Negative Path: melempar UnauthorizedAccess jika bukan anggota grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.getGroupDocuments(mockGroupId, "user-asing", {})
      ).rejects.toThrow("Anda bukan anggota grup ini.");
    });
  });
});
