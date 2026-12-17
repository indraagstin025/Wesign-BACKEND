import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { PrismaGroupRepository } from "../../../../../src/repository/prisma/PrismaGroupRepository.js";
import CommonError from "../../../../../src/errors/CommonError.js";

describe("PrismaGroupRepository", () => {
  let repository;
  let mockPrisma;

  const mockAdminId = "admin-uuid-1";
  const mockGroupId = 10;
  const mockGroupName = "Tim Dev";

  beforeEach(() => {
    mockPrisma = {
      group: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        count: jest.fn(),
      },
      groupMember: {
        create: jest.fn(),
      },
      document: {
        findMany: jest.fn(),
        count: jest.fn(),
      },
      $transaction: jest.fn(async (arg) => {
        if (typeof arg === "function") {
          return arg(mockPrisma);
        }
        if (Array.isArray(arg)) {
          return Promise.all(arg);
        }
        return arg;
      }),
    };

    repository = new PrismaGroupRepository(mockPrisma);
  });

  describe("constructor", () => {
    it("Negative Path: melempar InternalServerError jika prisma client null", () => {
      expect(() => new PrismaGroupRepository(null)).toThrow("Prisma Client tidak ditemukan.");
    });
  });

  describe("createWithAdmin", () => {
    it("Happy Path: berhasil membuat grup dan admin pertamanya dalam satu transaksi", async () => {
      // Arrange
      const createdGroup = { id: mockGroupId, name: mockGroupName, adminId: mockAdminId };
      mockPrisma.group.create.mockResolvedValue(createdGroup);
      mockPrisma.groupMember.create.mockResolvedValue({ id: 1, groupId: mockGroupId, role: "admin_group" });

      // Act
      const result = await repository.createWithAdmin(mockAdminId, mockGroupName);

      // Assert
      expect(result).toEqual(createdGroup);
      expect(mockPrisma.group.create).toHaveBeenCalledWith({
        data: { name: mockGroupName, adminId: mockAdminId },
      });
      expect(mockPrisma.groupMember.create).toHaveBeenCalledWith({
        data: { groupId: mockGroupId, userId: mockAdminId, role: "admin_group" },
      });
    });

    it("Negative Path: melempar DatabaseError jika transaksi gagal", async () => {
      // Arrange
      mockPrisma.group.create.mockRejectedValue(new Error("DB error"));

      // Act & Assert
      await expect(repository.createWithAdmin(mockAdminId, mockGroupName)).rejects.toThrow(
        CommonError
      );
    });
  });

  describe("findById", () => {
    it("Happy Path: berhasil mencari grup dengan includeSignatureImages false (default)", async () => {
      // Arrange
      const mockDetail = { id: mockGroupId, name: mockGroupName };
      mockPrisma.group.findUnique.mockResolvedValue(mockDetail);

      // Act
      const result = await repository.findById(mockGroupId);

      // Assert
      expect(result).toEqual(mockDetail);
      expect(mockPrisma.group.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockGroupId },
        })
      );
    });

    it("Happy Path: berhasil mencari grup dengan includeSignatureImages true", async () => {
      // Arrange
      mockPrisma.group.findUnique.mockResolvedValue({ id: mockGroupId });

      // Act
      const result = await repository.findById(mockGroupId, { includeSignatureImages: true });

      // Assert
      expect(result).toBeDefined();
    });
  });

  describe("update", () => {
    it("Happy Path: berhasil memperbarui data grup", async () => {
      // Arrange
      const updated = { id: mockGroupId, name: "Nama Baru" };
      mockPrisma.group.update.mockResolvedValue(updated);

      // Act
      const result = await repository.update(mockGroupId, { name: "Nama Baru" });

      // Assert
      expect(result).toEqual(updated);
      expect(mockPrisma.group.update).toHaveBeenCalledWith({
        where: { id: mockGroupId },
        data: { name: "Nama Baru" },
      });
    });
  });

  describe("findSummaryById", () => {
    it("Happy Path: berhasil mengambil metadata ringkasan dan counts", async () => {
      // Arrange
      const summary = { id: mockGroupId, name: mockGroupName, _count: { members: 3, documents: 5 } };
      mockPrisma.group.findUnique.mockResolvedValue(summary);

      // Act
      const result = await repository.findSummaryById(mockGroupId);

      // Assert
      expect(result).toEqual(summary);
    });
  });

  describe("countByAdminId", () => {
    it("Happy Path: berhasil menghitung total grup yang dimiliki admin", async () => {
      // Arrange
      mockPrisma.group.count.mockResolvedValue(2);

      // Act
      const result = await repository.countByAdminId(mockAdminId);

      // Assert
      expect(result).toBe(2);
      expect(mockPrisma.group.count).toHaveBeenCalledWith({
        where: { adminId: mockAdminId },
      });
    });
  });

  describe("deleteById", () => {
    it("Happy Path: berhasil menghapus grup", async () => {
      // Arrange
      mockPrisma.group.delete.mockResolvedValue({ id: mockGroupId });

      // Act
      const result = await repository.deleteById(mockGroupId);

      // Assert
      expect(result).toEqual({ count: 1 });
      expect(mockPrisma.group.delete).toHaveBeenCalledWith({
        where: { id: mockGroupId },
      });
    });

    it("Boundary Case: mengembalikan { count: 0 } saat grup tidak ditemukan (P2025)", async () => {
      const p2025 = new Error("Not found");
      p2025.code = "P2025";
      mockPrisma.group.delete.mockRejectedValue(p2025);

      const result = await repository.deleteById(mockGroupId);

      expect(result).toEqual({ count: 0 });
    });
  });

  describe("findDocumentsByGroupId", () => {
    it("Happy Path: berhasil mengambil dokumen grup dengan pagination standar", async () => {
      // Arrange
      const mockDocs = [{ id: "doc-1", title: "Kontrak" }];
      mockPrisma.document.findMany.mockResolvedValue(mockDocs);
      mockPrisma.document.count.mockResolvedValue(1);

      // Act
      const result = await repository.findDocumentsByGroupId(mockGroupId, {
        page: 1,
        limit: 5,
        search: "Kontrak",
        sortBy: "newest",
      });

      // Assert
      expect(result.data).toEqual(mockDocs);
      expect(result.meta).toEqual({ total: 1, page: 1, limit: 5, totalPages: 1 });
    });

    it("Happy Path: menangani sorting berbasis status custom", async () => {
      // Arrange
      const mockDocs = [
        { id: "doc-1", status: "completed", createdAt: "2026-01-01" },
        { id: "doc-2", status: "pending", createdAt: "2026-01-02" },
      ];
      mockPrisma.document.findMany.mockResolvedValue(mockDocs);

      // Act
      const result = await repository.findDocumentsByGroupId(mockGroupId, {
        page: 1,
        limit: 10,
        sortBy: "status",
      });

      // Assert
      expect(result.data[0].status).toBe("pending"); // pending comes before completed in custom order
      expect(result.meta.total).toBe(2);
    });
  });
});
