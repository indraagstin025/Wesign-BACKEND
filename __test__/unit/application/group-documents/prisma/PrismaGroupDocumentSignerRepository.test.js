import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { PrismaGroupDocumentSignerRepository } from "../../../../../src/repository/prisma/PrismaGroupDocumentSignerRepository.js";
import CommonError from "../../../../../src/errors/CommonError.js";

describe("PrismaGroupDocumentSignerRepository", () => {
  let repository;
  let mockPrisma;

  const mockDocId = "doc-111";
  const mockUserId = "user-222";
  const mockSignatureGroupId = 88;

  beforeEach(() => {
    mockPrisma = {
      groupDocumentSigner: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        createMany: jest.fn(),
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
        count: jest.fn(),
      },
      $transaction: jest.fn(),
    };

    repository = new PrismaGroupDocumentSignerRepository(mockPrisma);
  });

  describe("constructor", () => {
    it("Negative Path: melempar InternalServerError jika prisma client tidak diberikan", () => {
      // Act & Assert
      expect(() => new PrismaGroupDocumentSignerRepository(null)).toThrow(
        "Prisma Client required."
      );
    });
  });

  describe("findAllByDocumentId", () => {
    it("Happy Path: berhasil mengembalikan daftar signer dokumen", async () => {
      // Arrange
      const expectedSigners = [
        { userId: "u1", status: "PENDING", user: { id: "u1", name: "Alice" } },
      ];
      mockPrisma.groupDocumentSigner.findMany.mockResolvedValue(expectedSigners);

      // Act
      const result = await repository.findAllByDocumentId(mockDocId);

      // Assert
      expect(result).toEqual(expectedSigners);
      expect(mockPrisma.groupDocumentSigner.findMany).toHaveBeenCalledWith({
        where: { documentId: mockDocId },
        select: {
          userId: true,
          status: true,
          user: { select: { id: true, name: true } },
        },
      });
    });

    it("Negative Path: melempar DatabaseError jika query database gagal", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.findMany.mockRejectedValue(new Error("Connection timeout"));

      // Act & Assert
      await expect(repository.findAllByDocumentId(mockDocId)).rejects.toThrow(CommonError);
    });
  });

  describe("createSigners", () => {
    it("Happy Path: berhasil bulk create signer dengan status PENDING", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.createMany.mockResolvedValue({ count: 2 });

      // Act
      const result = await repository.createSigners(mockDocId, ["u1", "u2"]);

      // Assert
      expect(result).toEqual({ count: 2 });
      expect(mockPrisma.groupDocumentSigner.createMany).toHaveBeenCalledWith({
        data: [
          { documentId: mockDocId, userId: "u1", status: "PENDING" },
          { documentId: mockDocId, userId: "u2", status: "PENDING" },
        ],
        skipDuplicates: true,
      });
    });

    it("Negative Path: melempar DatabaseError saat query createMany gagal", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.createMany.mockRejectedValue(new Error("DB Error"));

      // Act & Assert
      await expect(repository.createSigners(mockDocId, ["u1"])).rejects.toThrow(CommonError);
    });
  });

  describe("findPendingByUserAndDoc", () => {
    it("Happy Path: mengembalikan signer pending yang cocok", async () => {
      // Arrange
      const mockRecord = { id: 1, userId: mockUserId, documentId: mockDocId, status: "PENDING" };
      mockPrisma.groupDocumentSigner.findFirst.mockResolvedValue(mockRecord);

      // Act
      const result = await repository.findPendingByUserAndDoc(mockUserId, mockDocId);

      // Assert
      expect(result).toEqual(mockRecord);
      expect(mockPrisma.groupDocumentSigner.findFirst).toHaveBeenCalledWith({
        where: {
          userId: mockUserId,
          documentId: mockDocId,
          status: "PENDING",
        },
      });
    });

    it("Negative Path: melempar DatabaseError jika query gagal", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.findFirst.mockRejectedValue(new Error("DB Error"));

      // Act & Assert
      await expect(repository.findPendingByUserAndDoc(mockUserId, mockDocId)).rejects.toThrow(CommonError);
    });
  });

  describe("findByUserAndDoc", () => {
    it("Happy Path: mengembalikan signer record beserta signatureGroup", async () => {
      // Arrange
      const mockRecord = { id: 1, userId: mockUserId, signatureGroup: { id: 88 } };
      mockPrisma.groupDocumentSigner.findFirst.mockResolvedValue(mockRecord);

      // Act
      const result = await repository.findByUserAndDoc(mockUserId, mockDocId);

      // Assert
      expect(result).toEqual(mockRecord);
      expect(mockPrisma.groupDocumentSigner.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockUserId, documentId: mockDocId },
        })
      );
    });
  });

  describe("findPendingByUser", () => {
    it("Happy Path: mengembalikan daftar task dokumen pending untuk dashboard", async () => {
      // Arrange
      const tasks = [{ id: 1, status: "PENDING", document: { id: "doc-1", title: "Doc" } }];
      mockPrisma.groupDocumentSigner.findMany.mockResolvedValue(tasks);

      // Act
      const result = await repository.findPendingByUser(mockUserId);

      // Assert
      expect(result).toEqual(tasks);
      expect(mockPrisma.groupDocumentSigner.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockUserId, status: "PENDING" },
          orderBy: { createdAt: "desc" },
        })
      );
    });
  });

  describe("updateStatusToSigned", () => {
    it("Happy Path: mengupdate status PENDING menjadi SIGNED", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.updateMany.mockResolvedValue({ count: 1 });

      // Act
      const result = await repository.updateStatusToSigned(mockDocId, mockUserId, mockSignatureGroupId);

      // Assert
      expect(result).toEqual({ count: 1 });
      expect(mockPrisma.groupDocumentSigner.updateMany).toHaveBeenCalledWith({
        where: {
          documentId: mockDocId,
          userId: mockUserId,
          status: "PENDING",
        },
        data: {
          status: "SIGNED",
          signatureGroupId: mockSignatureGroupId,
        },
      });
    });

    it("Boundary Case: count 0 ketika user tidak berstatus PENDING", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.updateMany.mockResolvedValue({ count: 0 });

      // Act
      const result = await repository.updateStatusToSigned(mockDocId, mockUserId, mockSignatureGroupId);

      // Assert
      expect(result).toEqual({ count: 0 });
    });
  });

  describe("updateSignatureId", () => {
    it("Happy Path: menghubungkan draft tanda tangan ke signer PENDING", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.updateMany.mockResolvedValue({ count: 1 });

      // Act
      const result = await repository.updateSignatureId(mockDocId, mockUserId, mockSignatureGroupId);

      // Assert
      expect(result).toEqual({ count: 1 });
      expect(mockPrisma.groupDocumentSigner.updateMany).toHaveBeenCalledWith({
        where: {
          documentId: mockDocId,
          userId: mockUserId,
          status: "PENDING",
        },
        data: {
          signatureGroupId: mockSignatureGroupId,
        },
      });
    });
  });

  describe("countPendingSigners & countRejectedSigners", () => {
    it("Happy Path: menghitung jumlah signer PENDING", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.count.mockResolvedValue(3);

      // Act
      const result = await repository.countPendingSigners(mockDocId);

      // Assert
      expect(result).toBe(3);
      expect(mockPrisma.groupDocumentSigner.count).toHaveBeenCalledWith({
        where: { documentId: mockDocId, status: "PENDING" },
      });
    });

    it("Happy Path: menghitung jumlah signer REJECTED", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.count.mockResolvedValue(1);

      // Act
      const result = await repository.countRejectedSigners(mockDocId);

      // Assert
      expect(result).toBe(1);
      expect(mockPrisma.groupDocumentSigner.count).toHaveBeenCalledWith({
        where: { documentId: mockDocId, status: "REJECTED" },
      });
    });
  });

  describe("deleteByDocumentId & deleteSpecificSigner", () => {
    it("Happy Path: menghapus semua signer di dokumen", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.deleteMany.mockResolvedValue({ count: 5 });

      // Act
      const result = await repository.deleteByDocumentId(mockDocId);

      // Assert
      expect(result).toEqual({ count: 5 });
      expect(mockPrisma.groupDocumentSigner.deleteMany).toHaveBeenCalledWith({
        where: { documentId: mockDocId },
      });
    });

    it("Happy Path: menghapus spesifik satu signer yang PENDING", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.deleteMany.mockResolvedValue({ count: 1 });

      // Act
      const result = await repository.deleteSpecificSigner(mockDocId, mockUserId);

      // Assert
      expect(result).toEqual({ count: 1 });
      expect(mockPrisma.groupDocumentSigner.deleteMany).toHaveBeenCalledWith({
        where: {
          documentId: mockDocId,
          userId: mockUserId,
          status: "PENDING",
        },
      });
    });
  });

  describe("replacePendingSigners", () => {
    it("Happy Path: menjalankan transaksi untuk menghapus dan menambah signer atomik", async () => {
      // Arrange
      const mockTx = {
        groupDocumentSigner: {
          deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
          createMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (callback) => callback(mockTx));

      // Act
      const result = await repository.replacePendingSigners(mockDocId, ["remove-user"], ["add-1", "add-2"]);

      // Assert
      expect(result).toEqual({ removed: 1, added: 2 });
      expect(mockTx.groupDocumentSigner.deleteMany).toHaveBeenCalledWith({
        where: {
          documentId: mockDocId,
          userId: { in: ["remove-user"] },
          status: "PENDING",
        },
      });
      expect(mockTx.groupDocumentSigner.createMany).toHaveBeenCalledWith({
        data: [
          { documentId: mockDocId, userId: "add-1", status: "PENDING" },
          { documentId: mockDocId, userId: "add-2", status: "PENDING" },
        ],
        skipDuplicates: true,
      });
    });

    it("Boundary Case: tidak memanggil deleteMany / createMany jika array kosong", async () => {
      // Arrange
      const mockTx = {
        groupDocumentSigner: {
          deleteMany: jest.fn(),
          createMany: jest.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (callback) => callback(mockTx));

      // Act
      const result = await repository.replacePendingSigners(mockDocId, [], []);

      // Assert
      expect(result).toEqual({ removed: 0, added: 0 });
      expect(mockTx.groupDocumentSigner.deleteMany).not.toHaveBeenCalled();
      expect(mockTx.groupDocumentSigner.createMany).not.toHaveBeenCalled();
    });
  });

  describe("resetSigners & markAllAsSigned", () => {
    it("Happy Path: mereset signer menjadi PENDING dan melepaskan signatureGroupId", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.updateMany.mockResolvedValue({ count: 2 });

      // Act
      const result = await repository.resetSigners(mockDocId);

      // Assert
      expect(result).toEqual({ count: 2 });
      expect(mockPrisma.groupDocumentSigner.updateMany).toHaveBeenCalledWith({
        where: { documentId: mockDocId },
        data: { status: "PENDING", signatureGroupId: null },
      });
    });

    it("Happy Path: mengunci seluruh signer PENDING menjadi SIGNED", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.updateMany.mockResolvedValue({ count: 3 });

      // Act
      const result = await repository.markAllAsSigned(mockDocId);

      // Assert
      expect(result).toEqual({ count: 3 });
      expect(mockPrisma.groupDocumentSigner.updateMany).toHaveBeenCalledWith({
        where: { documentId: mockDocId, status: "PENDING" },
        data: { status: "SIGNED" },
      });
    });
  });

  describe("deletePendingSignersByGroupAndUser", () => {
    it("Happy Path: membersihkan signer pending jika user di-kick dari group", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.deleteMany.mockResolvedValue({ count: 2 });

      // Act
      const result = await repository.deletePendingSignersByGroupAndUser(10, mockUserId);

      // Assert
      expect(result).toEqual({ count: 2 });
      expect(mockPrisma.groupDocumentSigner.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: mockUserId,
          status: "PENDING",
          document: { groupId: 10 },
        },
      });
    });
  });

  describe("updateStatusToRejected", () => {
    it("Happy Path: berhasil mengubah status PENDING menjadi REJECTED dengan alasan", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.updateMany.mockResolvedValue({ count: 1 });

      // Act
      const result = await repository.updateStatusToRejected(mockDocId, mockUserId, "Dokumen salah lampiran");

      // Assert
      expect(result).toEqual({ count: 1 });
      expect(mockPrisma.groupDocumentSigner.updateMany).toHaveBeenCalledWith({
        where: {
          documentId: mockDocId,
          userId: mockUserId,
          status: "PENDING",
        },
        data: {
          status: "REJECTED",
          rejectionReason: "Dokumen salah lampiran",
        },
      });
    });

    it("Boundary Case: count 0 ketika signer tidak ditemukan atau bukan PENDING", async () => {
      // Arrange
      mockPrisma.groupDocumentSigner.updateMany.mockResolvedValue({ count: 0 });

      // Act
      const result = await repository.updateStatusToRejected(mockDocId, mockUserId);

      // Assert
      expect(result).toEqual({ count: 0 });
    });
  });
});
