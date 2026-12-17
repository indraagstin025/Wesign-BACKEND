import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { PrismaGroupMemberRepository } from "../../../../../src/repository/prisma/PrismaGroupMemberRepository.js";
import CommonError from "../../../../../src/errors/CommonError.js";

describe("PrismaGroupMemberRepository", () => {
  let repository;
  let mockPrisma;
  let mockTx;

  const mockGroupId = 10;
  const mockUserId = "user-uuid-1";

  beforeEach(() => {
    mockTx = {
      groupInvitation: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      groupMember: {
        findFirst: jest.fn(),
        create: jest.fn(),
      },
    };

    mockPrisma = {
      groupMember: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        count: jest.fn(),
        delete: jest.fn(),
      },
      $transaction: jest.fn(async (cb) => cb(mockTx)),
    };

    repository = new PrismaGroupMemberRepository(mockPrisma);
  });

  describe("constructor", () => {
    it("Negative Path: melempar InternalServerError jika prisma client null", () => {
      expect(() => new PrismaGroupMemberRepository(null)).toThrow("Prisma client tidak ditemukan.");
    });
  });

  describe("findManyByGroupAndUserIds", () => {
    it("Happy Path: berhasil mengambil daftar member berdasarkan batch userIds", async () => {
      // Arrange
      mockPrisma.groupMember.findMany.mockResolvedValue([{ userId: "u1" }, { userId: "u2" }]);

      // Act
      const result = await repository.findManyByGroupAndUserIds(mockGroupId, ["u1", "u2"]);

      // Assert
      expect(result).toHaveLength(2);
      expect(mockPrisma.groupMember.findMany).toHaveBeenCalledWith({
        where: {
          groupId: mockGroupId,
          userId: { in: ["u1", "u2"] },
        },
        select: { userId: true },
      });
    });

    it("Boundary Case: mengembalikan array kosong jika userIds kosong", async () => {
      // Act
      const result = await repository.findManyByGroupAndUserIds(mockGroupId, []);

      // Assert
      expect(result).toEqual([]);
      expect(mockPrisma.groupMember.findMany).not.toHaveBeenCalled();
    });
  });

  describe("findByGroupAndUser", () => {
    it("Happy Path: berhasil mencari anggota dengan compound key unique_member_per_group", async () => {
      // Arrange
      const mockMember = { id: 1, groupId: mockGroupId, userId: mockUserId, role: "member" };
      mockPrisma.groupMember.findUnique.mockResolvedValue(mockMember);

      // Act
      const result = await repository.findByGroupAndUser(mockGroupId, mockUserId);

      // Assert
      expect(result).toEqual(mockMember);
      expect(mockPrisma.groupMember.findUnique).toHaveBeenCalledWith({
        where: {
          unique_member_per_group: {
            groupId: mockGroupId,
            userId: mockUserId,
          },
        },
        include: {
          group: { select: { id: true, name: true } },
        },
      });
    });
  });

  describe("findAllByUserId", () => {
    it("Happy Path: berhasil mengambil seluruh keanggotaan grup milik user", async () => {
      // Arrange
      mockPrisma.groupMember.findMany.mockResolvedValue([{ id: 1, groupId: mockGroupId }]);

      // Act
      const result = await repository.findAllByUserId(mockUserId);

      // Assert
      expect(result).toHaveLength(1);
      expect(mockPrisma.groupMember.findMany).toHaveBeenCalledWith({
        where: { userId: mockUserId },
      });
    });
  });

  describe("createFromInvitation", () => {
    it("Happy Path: berhasil menerima undangan tanpa batas limit", async () => {
      // Arrange
      const invitation = { id: 1, role: "member" };
      mockTx.groupInvitation.findUnique.mockResolvedValue({
        id: 1,
        groupId: mockGroupId,
        status: "active",
        expiresAt: new Date(Date.now() + 100000),
        usageLimit: null,
        role: "member",
      });
      mockTx.groupMember.findFirst.mockResolvedValue(null); // Belum member
      const newMember = { id: 99, groupId: mockGroupId, userId: mockUserId, role: "member" };
      mockTx.groupMember.create.mockResolvedValue(newMember);

      // Act
      const result = await repository.createFromInvitation(invitation, mockUserId);

      // Assert
      expect(result).toEqual(newMember);
      expect(mockTx.groupMember.create).toHaveBeenCalledWith({
        data: {
          groupId: mockGroupId,
          userId: mockUserId,
          role: "member",
        },
      });
      expect(mockTx.groupInvitation.update).not.toHaveBeenCalled();
    });

    it("Happy Path: mengurangi usageLimit dan mengubah status jadi used saat limit habis", async () => {
      // Arrange
      const invitation = { id: 1 };
      mockTx.groupInvitation.findUnique.mockResolvedValue({
        id: 1,
        groupId: mockGroupId,
        status: "active",
        expiresAt: new Date(Date.now() + 100000),
        usageLimit: 1, // Sisa 1
        role: "member",
      });
      mockTx.groupMember.findFirst.mockResolvedValue(null);
      mockTx.groupMember.create.mockResolvedValue({ id: 99 });
      mockTx.groupInvitation.update.mockResolvedValueOnce({ usageLimit: 0 }); // decrement

      // Act
      await repository.createFromInvitation(invitation, mockUserId);

      // Assert
      expect(mockTx.groupInvitation.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { usageLimit: { decrement: 1 } },
      });
      expect(mockTx.groupInvitation.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { status: "used" },
      });
    });

    it("Negative Path: melempar BadRequest jika undangan sudah tidak aktif", async () => {
      // Arrange
      mockTx.groupInvitation.findUnique.mockResolvedValue({
        id: 1,
        status: "revoked",
      });

      // Act & Assert
      await expect(repository.createFromInvitation({ id: 1 }, mockUserId)).rejects.toThrow(
        "Undangan sudah tidak aktif."
      );
    });

    it("Negative Path: melempar BadRequest jika undangan telah kedaluwarsa", async () => {
      // Arrange
      mockTx.groupInvitation.findUnique.mockResolvedValue({
        id: 1,
        status: "active",
        expiresAt: new Date(Date.now() - 100000), // Lewat waktu
      });

      // Act & Assert
      await expect(repository.createFromInvitation({ id: 1 }, mockUserId)).rejects.toThrow(
        "Undangan telah kedaluwarsa."
      );
    });

    it("Negative Path: melempar BadRequest jika user sudah menjadi anggota grup", async () => {
      // Arrange
      mockTx.groupInvitation.findUnique.mockResolvedValue({
        id: 1,
        groupId: mockGroupId,
        status: "active",
        expiresAt: new Date(Date.now() + 100000),
      });
      mockTx.groupMember.findFirst.mockResolvedValue({ id: 10 }); // Sudah ada

      // Act & Assert
      await expect(repository.createFromInvitation({ id: 1 }, mockUserId)).rejects.toThrow(
        "Anda sudah menjadi anggota grup ini."
      );
    });
  });

  describe("countByGroupId", () => {
    it("Happy Path: menghitung total anggota grup", async () => {
      // Arrange
      mockPrisma.groupMember.count.mockResolvedValue(8);

      // Act
      const result = await repository.countByGroupId(mockGroupId);

      // Assert
      expect(result).toBe(8);
      expect(mockPrisma.groupMember.count).toHaveBeenCalledWith({
        where: { groupId: mockGroupId },
      });
    });
  });

  describe("findMembersByGroupId", () => {
    it("Happy Path: berhasil mengambil daftar anggota grup dengan pagination dan pencarian", async () => {
      // Arrange
      const mockMembers = [{ id: 1, user: { name: "Budi" } }];
      mockPrisma.groupMember.count.mockResolvedValue(1);
      mockPrisma.groupMember.findMany.mockResolvedValue(mockMembers);

      // Act
      const result = await repository.findMembersByGroupId(mockGroupId, {
        page: 1,
        limit: 20,
        search: "Budi",
      });

      // Assert
      expect(result.data).toEqual(mockMembers);
      expect(result.pagination).toEqual({ total: 1, page: 1, limit: 20, totalPages: 1 });
      expect(mockPrisma.groupMember.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            groupId: mockGroupId,
            user: {
              OR: [
                { name: { contains: "Budi", mode: "insensitive" } },
                { email: { contains: "Budi", mode: "insensitive" } },
              ],
            },
          }),
        })
      );
    });
  });

  describe("deleteById", () => {
    it("Happy Path: berhasil menghapus anggota grup berdasarkan ID", async () => {
      // Arrange
      mockPrisma.groupMember.delete.mockResolvedValue({ id: 5 });

      // Act
      const result = await repository.deleteById(5);

      // Assert
      expect(result).toEqual({ count: 1 });
      expect(mockPrisma.groupMember.delete).toHaveBeenCalledWith({
        where: { id: 5 },
      });
    });

    it("Boundary Case: mengembalikan { count: 0 } saat record sudah terhapus (P2025)", async () => {
      const p2025 = new Error("Not found");
      p2025.code = "P2025";
      mockPrisma.groupMember.delete.mockRejectedValue(p2025);

      const result = await repository.deleteById(999);

      expect(result).toEqual({ count: 0 });
    });
  });

  describe("findAllAdminsByGroupId & findAdminByGroupId", () => {
    it("Happy Path: mengambil seluruh admin grup", async () => {
      // Arrange
      mockPrisma.groupMember.findMany.mockResolvedValue([{ userId: "a1" }, { userId: "a2" }]);

      // Act
      const result = await repository.findAllAdminsByGroupId(mockGroupId);

      // Assert
      expect(result).toHaveLength(2);
      expect(mockPrisma.groupMember.findMany).toHaveBeenCalledWith({
        where: { groupId: mockGroupId, role: "admin_group" },
        select: { userId: true, group: { select: { name: true } } },
      });
    });

    it("Happy Path: mengambil satu admin grup pertama", async () => {
      // Arrange
      mockPrisma.groupMember.findFirst.mockResolvedValue({ userId: "a1" });

      // Act
      const result = await repository.findAdminByGroupId(mockGroupId);

      // Assert
      expect(result).toEqual({ userId: "a1" });
      expect(mockPrisma.groupMember.findFirst).toHaveBeenCalledWith({
        where: { groupId: mockGroupId, role: "admin_group" },
        select: { userId: true, group: { select: { name: true } } },
      });
    });
  });
});
