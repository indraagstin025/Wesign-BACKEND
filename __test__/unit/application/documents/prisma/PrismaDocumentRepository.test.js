import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { PrismaDocumentRepository } from "../../../../../src/repository/prisma/PrismaDocumentRepository.js";
import CommonError from "../../../../../src/errors/CommonError.js";
import DocumentError from "../../../../../src/errors/DocumentError.js";

describe("PrismaDocumentRepository", () => {
  let repository;
  let mockPrisma;
  let mockTx;

  const mockUserId = "user-123";
  const mockDocId = "11111111-1111-4111-8111-111111111111";
  const mockVersionId = "22222222-2222-4222-8222-222222222222";

  beforeEach(() => {
    mockTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: mockUserId }]),
      document: {
        findFirst: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      documentVersion: {
        findFirst: jest.fn(),
        create: jest.fn(),
        deleteMany: jest.fn(),
      },
      signaturePersonal: {
        deleteMany: jest.fn(),
      },
      groupDocumentSigner: {
        createMany: jest.fn(),
      },
    };

    mockPrisma = {
      $transaction: jest.fn(async (arg) => {
        if (typeof arg === "function") {
          return arg(mockTx);
        }
        if (Array.isArray(arg)) {
          return Promise.all(arg);
        }
        return null;
      }),
      $queryRaw: jest.fn(),
      $executeRaw: jest.fn(),
      document: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      documentVersion: {
        findMany: jest.fn(),
      },
    };

    repository = new PrismaDocumentRepository(mockPrisma);
  });

  describe("createWithFirstVersion", () => {
    it("Happy Path: berhasil membuat dokumen dan versi pertama dalam transaksi", async () => {
      // Arrange
      const title = "Surat Perjanjian";
      const url = "https://b2.storage/doc.pdf";
      const hash = "hash-abc-123";

      mockTx.documentVersion.findFirst.mockResolvedValue(null);
      mockTx.document.findFirst.mockResolvedValue(null);

      const createdDoc = { id: mockDocId, title, userId: mockUserId, status: "pending" };
      const createdVersion = { id: mockVersionId, documentId: mockDocId, hash };
      const finalDoc = { ...createdDoc, currentVersionId: mockVersionId, currentVersion: createdVersion };

      mockTx.document.create.mockResolvedValue(createdDoc);
      mockTx.documentVersion.create.mockResolvedValue(createdVersion);
      mockTx.document.update.mockResolvedValue(finalDoc);

      // Act
      const result = await repository.createWithFirstVersion(mockUserId, title, url, hash);

      // Assert
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockTx.documentVersion.findFirst).toHaveBeenCalled();
      expect(mockTx.document.findFirst).toHaveBeenCalled();
      expect(mockTx.document.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: mockUserId, title, status: "pending" }),
      });
      expect(mockTx.documentVersion.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ documentId: mockDocId, hash, url }),
      });
      expect(mockTx.document.update).toHaveBeenCalledWith({
        where: { id: mockDocId },
        data: { currentVersionId: mockVersionId },
        include: { currentVersion: true },
      });
      expect(result).toEqual(finalDoc);
    });

    it("Negative Path: melempar AlreadyExists jika hash file duplikat dalam dokumen personal user", async () => {
      // Arrange
      mockTx.documentVersion.findFirst.mockResolvedValue({ id: "existing-ver-hash" });

      // Act & Assert
      await expect(
        repository.createWithFirstVersion(mockUserId, "Title", "url", "duplicate-hash")
      ).rejects.toThrow(DocumentError);

      expect(mockTx.document.create).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar DuplicateTitle jika judul duplikat dalam dokumen personal user", async () => {
      // Arrange
      mockTx.documentVersion.findFirst.mockResolvedValue(null);
      mockTx.document.findFirst.mockResolvedValue({ id: "existing-doc-title" });

      // Act & Assert
      await expect(
        repository.createWithFirstVersion(mockUserId, "Duplicate Title", "url", "unique-hash")
      ).rejects.toThrow("Dokumen dengan judul \"Duplicate Title\" sudah ada");

      expect(mockTx.document.create).not.toHaveBeenCalled();
    });

    it("Negative Path: menangkap P2002 unique constraint error dari database dan memetakan ke Domain Error", async () => {
      // Arrange
      const p2002Error = new Error("Unique constraint failed");
      p2002Error.code = "P2002";
      p2002Error.meta = { target: ["title", "documents_personal_title_unique"] };

      mockPrisma.$transaction.mockRejectedValue(p2002Error);

      // Act & Assert
      await expect(
        repository.createWithFirstVersion(mockUserId, "Clashing Title", "url", "hash")
      ).rejects.toThrow("Dokumen dengan judul \"Clashing Title\" sudah ada");
    });
  });

  describe("findAllByUserId", () => {
    it("Happy Path: mengambil daftar dokumen dengan paginasi dan filter", async () => {
      // Arrange
      const docs = [{ id: mockDocId, title: "Doc 1" }];
      mockPrisma.document.findMany.mockReturnValue(Promise.resolve(docs));
      mockPrisma.document.count.mockReturnValue(Promise.resolve(1));

      // Act
      const result = await repository.findAllByUserId(mockUserId, "Doc", 1, 10, "pending");

      // Assert
      expect(result.data).toEqual(docs);
      expect(result.meta).toEqual({
        total: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
      });
    });

    it("Negative Path: melempar CommonError.DatabaseError jika prisma error", async () => {
      // Arrange
      mockPrisma.$transaction.mockRejectedValue(new Error("Database disconnected"));

      // Act & Assert
      await expect(repository.findAllByUserId(mockUserId)).rejects.toThrow(CommonError);
    });
  });

  describe("findById", () => {
    it("Happy Path: mengembalikan dokumen lengkap dengan include yang dibutuhkan", async () => {
      // Arrange
      const doc = { id: mockDocId, title: "Doc Detail" };
      mockPrisma.document.findUnique.mockResolvedValue(doc);

      // Act
      const result = await repository.findById(mockDocId, mockUserId);

      // Assert
      expect(mockPrisma.document.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockDocId },
        })
      );
      expect(result).toEqual(doc);
    });

    it("Negative Path: melempar CommonError.DatabaseError jika query gagal", async () => {
      // Arrange
      mockPrisma.document.findUnique.mockRejectedValue(new Error("Connection refused"));

      // Act & Assert
      await expect(repository.findById(mockDocId, mockUserId)).rejects.toThrow(CommonError);
    });
  });

  describe("update & updateMetadata", () => {
    it("update: berhasil update field yang diizinkan", async () => {
      // Arrange
      const updated = { id: mockDocId, title: "Updated Title", status: "completed" };
      mockPrisma.document.update.mockResolvedValue(updated);

      // Act
      const result = await repository.update(mockDocId, {
        title: "Updated Title",
        status: "completed",
        unauthorizedField: "malicious",
      });

      // Assert
      expect(mockPrisma.document.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockDocId },
          data: { title: "Updated Title", status: "completed" },
        })
      );
      expect(result).toEqual(updated);
    });

    it("update: mengembalikan null dengan graceful warning jika error P2025 (Record Not Found)", async () => {
      // Arrange
      const p2025Error = new Error("Record to update not found.");
      p2025Error.code = "P2025";
      mockPrisma.document.update.mockRejectedValue(p2025Error);

      // Act
      const result = await repository.update(mockDocId, { title: "Test" });

      // Assert
      expect(result).toBeNull();
    });

    it("updateMetadata: hanya meneruskan title dan type, mengabaikan field internal", async () => {
      // Arrange
      const spyUpdate = jest.spyOn(repository, "update").mockResolvedValue({ id: mockDocId });

      // Act
      await repository.updateMetadata(mockDocId, {
        title: "Valid Title",
        type: "General",
        status: "COMPLETED", // Should be ignored in updateMetadata
      });

      // Assert
      expect(spyUpdate).toHaveBeenCalledWith(mockDocId, {
        title: "Valid Title",
        type: "General",
      });
    });

    it("updateMetadata: jika tidak ada field valid, mengembalikan findUnique tanpa panggil update", async () => {
      // Arrange
      const existingDoc = { id: mockDocId, title: "Original Title" };
      mockPrisma.document.findUnique.mockResolvedValue(existingDoc);
      const spyUpdate = jest.spyOn(repository, "update");

      // Act
      const result = await repository.updateMetadata(mockDocId, { invalidField: "value" });

      // Assert
      expect(spyUpdate).not.toHaveBeenCalled();
      expect(result).toEqual(existingDoc);
    });
  });

  describe("rollbackToVersion", () => {
    it("Happy Path: mengeksekusi rollback atomic dan mengembalikan list file URL yang dibuang", async () => {
      // Arrange
      const targetVersionId = "ver-target-111";
      const removedVersionIds = ["ver-old-222"];

      mockPrisma.documentVersion.findMany.mockResolvedValue([
        { id: "ver-old-222", url: "https://b2.storage/old-file.pdf" },
      ]);

      const rolledBackDoc = { id: mockDocId, currentVersionId: targetVersionId, status: "pending" };
      mockTx.document.update.mockResolvedValue(rolledBackDoc);
      mockTx.signaturePersonal.deleteMany.mockResolvedValue({ count: 1 });
      mockTx.documentVersion.deleteMany.mockResolvedValue({ count: 1 });

      // Act
      const result = await repository.rollbackToVersion(mockDocId, {
        targetVersionId,
        removedVersionIds,
      });

      // Assert
      expect(mockPrisma.documentVersion.findMany).toHaveBeenCalledWith({
        where: { documentId: mockDocId, id: { in: removedVersionIds } },
        select: { id: true, url: true },
      });
      expect(mockTx.document.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockDocId },
          data: expect.objectContaining({
            currentVersion: { connect: { id: targetVersionId } },
            status: "pending",
            signedFileUrl: null,
          }),
        })
      );
      expect(mockTx.signaturePersonal.deleteMany).toHaveBeenCalled();
      expect(mockTx.documentVersion.deleteMany).toHaveBeenCalled();
      expect(result).toEqual({
        updatedDoc: rolledBackDoc,
        removedFileUrls: ["https://b2.storage/old-file.pdf"],
      });
    });
  });

  describe("deleteById", () => {
    it("Happy Path: mengembalikan { count: 1 } saat penghapusan sukses", async () => {
      // Arrange
      mockPrisma.document.delete.mockResolvedValue({ id: mockDocId });

      // Act
      const result = await repository.deleteById(mockDocId);

      // Assert
      expect(result).toEqual({ count: 1 });
      expect(mockPrisma.document.delete).toHaveBeenCalledWith({ where: { id: mockDocId } });
    });

    it("Idempotent Path: mengembalikan { count: 0 } jika record tidak ditemukan (P2025)", async () => {
      // Arrange
      const p2025 = new Error("Record to delete does not exist.");
      p2025.code = "P2025";
      mockPrisma.document.delete.mockRejectedValue(p2025);

      // Act
      const result = await repository.deleteById(mockDocId);

      // Assert
      expect(result).toEqual({ count: 0 });
    });

    it("Negative Path: melempar Conflict jika terdapat FK relasi aktif (P2003)", async () => {
      // Arrange
      const p2003 = new Error("Foreign key constraint failed.");
      p2003.code = "P2003";
      mockPrisma.document.delete.mockRejectedValue(p2003);

      // Act & Assert
      await expect(repository.deleteById(mockDocId)).rejects.toThrow(
        "Dokumen masih memiliki relasi aktif"
      );
    });

    it("Negative Path: melempar DatabaseError jika terjadi error tak terduga", async () => {
      // Arrange
      mockPrisma.document.delete.mockRejectedValue(new Error("Connection reset"));

      // Act & Assert
      await expect(repository.deleteById(mockDocId)).rejects.toThrow(CommonError);
    });
  });

  describe("Soft Delete & Trash Operations", () => {
    it("restore: memanggil $queryRaw untuk mengembalikan deleted_at ke NULL", async () => {
      // Arrange
      const restoredDoc = { id: mockDocId, deletedAt: null };
      mockPrisma.$queryRaw.mockResolvedValue([restoredDoc]);

      // Act
      const result = await repository.restore(mockDocId);

      // Assert
      expect(mockPrisma.$queryRaw).toHaveBeenCalled();
      expect(result).toEqual(restoredDoc);
    });

    it("findDeletedById: mencari dokumen yang memiliki deletedAt not null", async () => {
      // Arrange
      const deletedDoc = { id: mockDocId, deletedAt: new Date() };
      mockPrisma.document.findFirst.mockResolvedValue(deletedDoc);

      // Act
      const result = await repository.findDeletedById(mockDocId);

      // Assert
      expect(mockPrisma.document.findFirst).toHaveBeenCalledWith({
        where: { id: mockDocId, deletedAt: { not: null } },
      });
      expect(result).toEqual(deletedDoc);
    });

    it("hardDelete: memanggil $executeRaw untuk bypass soft delete", async () => {
      // Arrange
      mockPrisma.$executeRaw.mockResolvedValue(1);

      // Act
      const result = await repository.hardDelete(mockDocId);

      // Assert
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
      expect(result).toEqual({ count: 1 });
    });

    it("findDeleted: paginasi query dokumen terhapus dalam trash", async () => {
      // Arrange
      const docs = [{ id: mockDocId, deletedAt: new Date() }];
      mockPrisma.document.findMany.mockResolvedValue(docs);
      mockPrisma.document.count.mockResolvedValue(1);

      // Act
      const result = await repository.findDeleted({ page: 1, limit: 10, userId: mockUserId, scope: "personal" });

      // Assert
      expect(result.data).toEqual(docs);
      expect(result.meta.total).toBe(1);
    });
  });
});
