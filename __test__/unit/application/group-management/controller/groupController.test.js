import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { createGroupController } from "../../../../../src/controllers/groupController.js";
import GroupError from "../../../../../src/errors/GroupError.js";

describe("groupController", () => {
  let controller;
  let mockGroupService;
  let mockReq;
  let mockRes;

  const mockAdminId = "admin-123";
  const mockGroupId = 10;

  beforeEach(() => {
    mockGroupService = {
      createGroup: jest.fn(),
      getAllUserGroups: jest.fn(),
      getGroupById: jest.fn(),
      getGroupSummary: jest.fn(),
      getGroupMembers: jest.fn(),
      updateGroup: jest.fn(),
      deleteGroup: jest.fn(),
      createInvitation: jest.fn(),
      acceptInvitation: jest.fn(),
      removeMember: jest.fn(),
      getGroupDocuments: jest.fn(),
    };

    controller = createGroupController(mockGroupService);

    mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };

    mockReq = {
      user: { id: mockAdminId },
      params: { groupId: String(mockGroupId) },
      query: {},
      body: {},
      headers: {},
    };
  });

  describe("createGroup", () => {
    it("Happy Path: berhasil membuat grup baru (201 Created)", async () => {
      // Arrange
      mockReq.body = { name: "Tim Desain" };
      const createdGroup = { id: mockGroupId, name: "Tim Desain", adminId: mockAdminId };
      mockGroupService.createGroup.mockResolvedValue(createdGroup);

      // Act
      await controller.createGroup(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Grup berhasil dibuat.",
          data: createdGroup,
        })
      );
      expect(mockGroupService.createGroup).toHaveBeenCalledWith(mockAdminId, "Tim Desain");
    });

    it("Negative Path: melempar BadRequest jika nama grup kosong atau hanya spasi", async () => {
      // Arrange
      mockReq.body = { name: "   " };

      // Act & Assert
      await expect(controller.createGroup(mockReq, mockRes)).rejects.toThrow(
        "Nama grup tidak boleh kosong."
      );
    });

    it("Negative Path: melempar BadRequest jika nama grup melebihi 100 karakter", async () => {
      // Arrange
      mockReq.body = { name: "G".repeat(101) };

      // Act & Assert
      await expect(controller.createGroup(mockReq, mockRes)).rejects.toThrow(
        "Nama grup maksimal 100 karakter."
      );
    });
  });

  describe("getAllUserGroups", () => {
    it("Happy Path: berhasil mengambil daftar grup pengguna (200 OK)", async () => {
      // Arrange
      const groupsList = [{ id: 1, name: "Grup 1" }];
      mockGroupService.getAllUserGroups.mockResolvedValue(groupsList);

      // Act
      await controller.getAllUserGroups(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: groupsList,
        })
      );
      expect(mockGroupService.getAllUserGroups).toHaveBeenCalledWith(mockAdminId);
    });
  });

  describe("getGroupById", () => {
    it("Happy Path: berhasil mengambil detail grup dan menormalisasi avatar", async () => {
      // Arrange
      mockReq.query = { includeSignatureImages: "true" };
      const groupData = {
        id: mockGroupId,
        name: "Grup A",
        admin: { profilePictureUrl: "avatars/admin.png" },
        members: [{ user: { profilePictureUrl: "avatars/m1.png" } }],
        documents: [{ signerRequests: [{ user: { profilePictureUrl: "avatars/s1.png" } }] }],
      };
      mockGroupService.getGroupById.mockResolvedValue(groupData);

      // Act
      await controller.getGroupById(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: expect.objectContaining({ id: mockGroupId }),
        })
      );
      expect(mockGroupService.getGroupById).toHaveBeenCalledWith(mockGroupId, mockAdminId, {
        includeSignatureImages: true,
      });
    });
  });

  describe("getGroupSummary", () => {
    it("Happy Path: berhasil mengambil ringkasan grup", async () => {
      // Arrange
      const summaryData = {
        id: mockGroupId,
        name: "Grup Ringkas",
        members_count: 5,
        admin: { profilePictureUrl: "avatars/a.png" },
      };
      mockGroupService.getGroupSummary.mockResolvedValue(summaryData);

      // Act
      await controller.getGroupSummary(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: summaryData,
        })
      );
      expect(mockGroupService.getGroupSummary).toHaveBeenCalledWith(mockGroupId, mockAdminId);
    });
  });

  describe("getGroupMembers", () => {
    it("Happy Path: berhasil mengambil daftar anggota grup dengan paginasi dan pencarian", async () => {
      // Arrange
      mockReq.query = { page: "2", limit: "10", search: "Budi" };
      const membersData = {
        data: [{ id: 1, user: { name: "Budi", profilePictureUrl: "avatars/b.png" } }],
        meta: { total: 1, page: 2 },
      };
      mockGroupService.getGroupMembers.mockResolvedValue(membersData);

      // Act
      await controller.getGroupMembers(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: membersData,
        })
      );
      expect(mockGroupService.getGroupMembers).toHaveBeenCalledWith(mockGroupId, mockAdminId, {
        page: 2,
        limit: 10,
        search: "Budi",
      });
    });
  });

  describe("updateGroup", () => {
    it("Happy Path: berhasil memperbarui nama grup (200 OK)", async () => {
      // Arrange
      mockReq.body = { name: "Nama Baru Grup" };
      const updated = { id: mockGroupId, name: "Nama Baru Grup" };
      mockGroupService.updateGroup.mockResolvedValue(updated);

      // Act
      await controller.updateGroup(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Nama grup berhasil diperbarui.",
          data: updated,
        })
      );
      expect(mockGroupService.updateGroup).toHaveBeenCalledWith(mockGroupId, mockAdminId, "Nama Baru Grup");
    });

    it("Negative Path: melempar BadRequest jika nama kosong", async () => {
      // Arrange
      mockReq.body = { name: "" };

      // Act & Assert
      await expect(controller.updateGroup(mockReq, mockRes)).rejects.toThrow(
        "Properti 'name' wajib diisi."
      );
    });

    it("Negative Path: melempar BadRequest jika nama lebih dari 100 karakter", async () => {
      // Arrange
      mockReq.body = { name: "A".repeat(101) };

      // Act & Assert
      await expect(controller.updateGroup(mockReq, mockRes)).rejects.toThrow(
        "Nama grup maksimal 100 karakter."
      );
    });
  });

  describe("deleteGroup", () => {
    it("Happy Path: berhasil menghapus grup secara permanen (200 OK)", async () => {
      // Arrange
      mockGroupService.deleteGroup.mockResolvedValue();

      // Act
      await controller.deleteGroup(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Grup telah berhasil dihapus.",
        })
      );
      expect(mockGroupService.deleteGroup).toHaveBeenCalledWith(mockGroupId, mockAdminId);
    });
  });

  describe("createInvitation", () => {
    it("Happy Path: berhasil membuat tautan undangan grup (201 Created)", async () => {
      // Arrange
      mockReq.body = { role: "member" };
      const invitationResult = {
        id: 1,
        groupId: mockGroupId,
        token: "tok-abc-123",
        role: "member",
      };
      mockGroupService.createInvitation.mockResolvedValue(invitationResult);

      // Act
      await controller.createInvitation(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: expect.objectContaining({
            token: "tok-abc-123",
            invitationLink: expect.stringContaining("/join?token=tok-abc-123"),
          }),
        })
      );
      expect(mockGroupService.createInvitation).toHaveBeenCalledWith(mockGroupId, mockAdminId, "member");
    });

    it("Negative Path: melempar BadRequest jika role tidak valid", async () => {
      // Arrange
      mockReq.body = { role: "super_admin_ilegal" };

      // Act & Assert
      await expect(controller.createInvitation(mockReq, mockRes)).rejects.toThrow(
        "Properti 'role' wajib diisi dan harus salah satu dari: member, admin_group, viewer."
      );
    });
  });

  describe("acceptInvitation", () => {
    it("Happy Path: berhasil menerima undangan dan bergabung ke grup (201 Created)", async () => {
      // Arrange
      mockReq.body = { token: "tok-abc-123" };
      const newMember = { id: 10, groupId: mockGroupId, userId: mockAdminId };
      mockGroupService.acceptInvitation.mockResolvedValue(newMember);

      // Act
      await controller.acceptInvitation(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Berhasil bergabung dengan grup.",
          data: newMember,
        })
      );
      expect(mockGroupService.acceptInvitation).toHaveBeenCalledWith("tok-abc-123", mockAdminId);
    });

    it("Negative Path: melempar BadRequest jika token tidak disertakan", async () => {
      // Arrange
      mockReq.body = { token: "" };

      // Act & Assert
      await expect(controller.acceptInvitation(mockReq, mockRes)).rejects.toThrow(
        "Token undangan wajib diisi."
      );
    });
  });

  describe("removeMember", () => {
    it("Happy Path: berhasil mengeluarkan anggota dari grup (200 OK)", async () => {
      // Arrange
      mockReq.params.userIdToRemove = "user-to-kick";
      mockGroupService.removeMember.mockResolvedValue();

      // Act
      await controller.removeMember(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Anggota berhasil dikeluarkan dari grup.",
        })
      );
      expect(mockGroupService.removeMember).toHaveBeenCalledWith(mockGroupId, mockAdminId, "user-to-kick");
    });

    it("Negative Path: melempar BadRequest jika userIdToRemove kosong", async () => {
      // Arrange
      mockReq.params.userIdToRemove = "   ";

      // Act & Assert
      await expect(controller.removeMember(mockReq, mockRes)).rejects.toThrow(
        "User ID yang akan dikeluarkan wajib diisi."
      );
    });
  });

  describe("getGroupDocuments", () => {
    it("Happy Path: berhasil mengambil daftar dokumen grup dengan filter dan paginasi (200 OK)", async () => {
      // Arrange
      mockReq.query = {
        page: "1",
        limit: "5",
        status: "pending",
        sortBy: "newest",
        includeSignatureImages: "false",
      };
      const docsResult = {
        data: [
          {
            id: "doc-1",
            title: "Dokumen 1",
            signerRequests: [{ user: { profilePictureUrl: "avatars/u.png" } }],
          },
        ],
        meta: { total: 1 },
      };
      mockGroupService.getGroupDocuments.mockResolvedValue(docsResult);

      // Act
      await controller.getGroupDocuments(mockReq, mockRes);

      // Assert
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: docsResult,
        })
      );
      expect(mockGroupService.getGroupDocuments).toHaveBeenCalledWith(
        mockGroupId,
        mockAdminId,
        expect.objectContaining({
          page: 1,
          limit: 5,
          status: "pending",
          sortBy: "newest",
          includeSignatureImages: false,
        })
      );
    });

    it("Negative Path: melempar BadRequest jika status dokumen tidak valid", async () => {
      // Arrange
      mockReq.query = { status: "invalid_status_xyz" };

      // Act & Assert
      await expect(controller.getGroupDocuments(mockReq, mockRes)).rejects.toThrow(
        "Status dokumen tidak valid."
      );
    });

    it("Negative Path: melempar BadRequest jika sortBy tidak valid", async () => {
      // Arrange
      mockReq.query = { sortBy: "random_sort" };

      // Act & Assert
      await expect(controller.getGroupDocuments(mockReq, mockRes)).rejects.toThrow(
        "Sort dokumen tidak valid."
      );
    });
  });
});
