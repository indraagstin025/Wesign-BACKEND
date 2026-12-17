import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { PrismaGroupSignatureRepository } from "../../../../../src/repository/prisma/PrismaGroupSignatureRepository.js";
import CommonError from "../../../../../src/errors/CommonError.js";

describe("PrismaGroupSignatureRepository", () => {
  let repository;
  let mockPrisma;
  let mockTx;

  const mockVersionId = "ver-100";
  const mockUserId = "user-signer-1";
  const mockSignatureId = "sig-100";
  const mockDocId = "11111111-1111-4111-8111-111111111111";

  beforeEach(() => {
    mockTx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      signatureGroup: {
        create: jest.fn(),
        update: jest.fn(),
      },
      groupDocumentSigner: {
        updateMany: jest.fn(),
        count: jest.fn(),
      },
    };

    mockPrisma = {
      signatureGroup: {
        create: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        delete: jest.fn(),
        deleteMany: jest.fn(),
      },
      $transaction: jest.fn(async (cb) => cb(mockTx)),
    };

    repository = new PrismaGroupSignatureRepository(mockPrisma);
  });

  describe("create", () => {
    it("Happy Path: berhasil membuat draft signature dengan pemetaan method dan status DRAFT", async () => {
      // Arrange
      const inputData = {
        id: mockSignatureId,
        documentVersionId: mockVersionId,
        userId: mockUserId,
        pageNumber: 1,
        positionX: 100.5,
        positionY: 200.5,
        width: 150,
        height: 50,
        method: "signature", // Akan di-map ke 'canvas'
        status: "draft",
        ipAddress: "192.168.1.1",
        userAgent: "Mozilla/5.0",
      };

      const createdRecord = { id: mockSignatureId, ...inputData, method: "canvas" };
      mockPrisma.signatureGroup.create.mockResolvedValue(createdRecord);

      // Act
      const result = await repository.create(inputData);

      // Assert
      expect(result).toEqual(createdRecord);
      expect(mockPrisma.signatureGroup.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            id: mockSignatureId,
            documentVersion: { connect: { id: mockVersionId } },
            signer: { connect: { id: mockUserId } },
            method: "canvas",
            status: "DRAFT",
            signedAt: null,
            ipAddress: "192.168.1.1",
            userAgent: "Mozilla/5.0",
          }),
        })
      );
    });

    it("Happy Path: berhasil membuat signature berstatus SIGNED dengan signedAt otomatis terisi", async () => {
      // Arrange
      const inputData = {
        documentVersionId: mockVersionId,
        userId: mockUserId,
        pageNumber: 2,
        positionX: 50,
        positionY: 60,
        status: "SIGNED",
        method: "typed",
      };
      mockPrisma.signatureGroup.create.mockResolvedValue({ id: "sig-2" });

      // Act
      await repository.create(inputData);

      // Assert
      expect(mockPrisma.signatureGroup.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "SIGNED",
            signedAt: expect.any(Date),
            method: "typed",
          }),
        })
      );
    });
  });

  describe("findById & findOwnershipById", () => {
    it("Happy Path: findById menyertakan relasi lengkap untuk verifikasi dan background job", async () => {
      // Arrange
      const mockResult = {
        id: mockSignatureId,
        signer: { id: mockUserId, name: "Signer" },
        documentVersion: { document: { owner: { id: "owner-1" } } },
      };
      mockPrisma.signatureGroup.findUnique.mockResolvedValue(mockResult);

      // Act
      const result = await repository.findById(mockSignatureId);

      // Assert
      expect(result).toEqual(mockResult);
      expect(mockPrisma.signatureGroup.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockSignatureId },
          include: expect.objectContaining({
            signer: true,
            documentVersion: expect.any(Object),
          }),
        })
      );
    });

    it("Happy Path: findOwnershipById hanya mengambil field kepemilikan ringan", async () => {
      // Arrange
      const mockResult = { id: mockSignatureId, signerId: mockUserId, status: "DRAFT" };
      mockPrisma.signatureGroup.findUnique.mockResolvedValue(mockResult);

      // Act
      const result = await repository.findOwnershipById(mockSignatureId);

      // Assert
      expect(result).toEqual(mockResult);
      expect(mockPrisma.signatureGroup.findUnique).toHaveBeenCalledWith({
        where: { id: mockSignatureId },
        select: {
          id: true,
          signerId: true,
          documentVersionId: true,
          status: true,
        },
      });
    });
  });

  describe("updateConditional", () => {
    it("Happy Path: melakukan updateMany dengan guard signerId dan status DRAFT", async () => {
      // Arrange
      mockPrisma.signatureGroup.updateMany.mockResolvedValue({ count: 1 });

      // Act
      const result = await repository.updateConditional({
        id: mockSignatureId,
        signerId: mockUserId,
        requireStatus: "draft",
        data: { positionX: 120, positionY: 220, width: 100, height: 40, pageNumber: 1 },
      });

      // Assert
      expect(result).toEqual({ count: 1 });
      expect(mockPrisma.signatureGroup.updateMany).toHaveBeenCalledWith({
        where: {
          id: mockSignatureId,
          signerId: mockUserId,
          status: "DRAFT",
        },
        data: {
          positionX: 120,
          positionY: 220,
          width: 100,
          height: 40,
          pageNumber: 1,
        },
      });
    });
  });

  describe("findByIdForVerification", () => {
    it("Happy Path: mengambil metadata verifikasi spesifik", async () => {
      // Arrange
      const mockVerificationData = {
        id: mockSignatureId,
        signedAt: new Date(),
        accessCode: "AC-1234",
        signer: { name: "Budi" },
      };
      mockPrisma.signatureGroup.findUnique.mockResolvedValue(mockVerificationData);

      // Act
      const result = await repository.findByIdForVerification(mockSignatureId);

      // Assert
      expect(result).toEqual(mockVerificationData);
      expect(mockPrisma.signatureGroup.findUnique).toHaveBeenCalledWith({
        where: { id: mockSignatureId },
        select: expect.objectContaining({
          id: true,
          signedAt: true,
          accessCode: true,
          signer: expect.any(Object),
          documentVersion: expect.any(Object),
        }),
      });
    });
  });

  describe("findBySignerAndVersion & findAllByVersionId", () => {
    it("Happy Path: mencari signature milik user di versi tertentu", async () => {
      // Arrange
      mockPrisma.signatureGroup.findFirst.mockResolvedValue({ id: mockSignatureId });

      // Act
      const result = await repository.findBySignerAndVersion(mockUserId, mockVersionId);

      // Assert
      expect(result).toEqual({ id: mockSignatureId });
      expect(mockPrisma.signatureGroup.findFirst).toHaveBeenCalledWith({
        where: { signerId: mockUserId, documentVersionId: mockVersionId },
      });
    });

    it("Happy Path: mengambil seluruh signatures dalam satu versi dokumen", async () => {
      // Arrange
      mockPrisma.signatureGroup.findMany.mockResolvedValue([{ id: "sig-1" }, { id: "sig-2" }]);

      // Act
      const result = await repository.findAllByVersionId(mockVersionId);

      // Assert
      expect(result).toHaveLength(2);
      expect(mockPrisma.signatureGroup.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { documentVersionId: mockVersionId },
          take: 100,
          orderBy: { signedAt: "asc" },
        })
      );
    });
  });

  describe("findFinalAccessCodeByDocumentId", () => {
    it("Happy Path: mengembalikan accessCode pertama jika ditemukan", async () => {
      // Arrange
      mockPrisma.signatureGroup.findFirst.mockResolvedValue({ accessCode: "FINAL-CODE" });

      // Act
      const result = await repository.findFinalAccessCodeByDocumentId(mockDocId);

      // Assert
      expect(result).toBe("FINAL-CODE");
    });

    it("Boundary Case: mengembalikan null jika tidak ada record accessCode", async () => {
      // Arrange
      mockPrisma.signatureGroup.findFirst.mockResolvedValue(null);

      // Act
      const result = await repository.findFinalAccessCodeByDocumentId(mockDocId);

      // Assert
      expect(result).toBeNull();
    });
  });

  describe("update", () => {
    it("Happy Path: berhasil memperbarui data signature dan mengisi signedAt jika status SIGNED", async () => {
      // Arrange
      const updatedRecord = { id: mockSignatureId, status: "SIGNED" };
      mockPrisma.signatureGroup.update.mockResolvedValue(updatedRecord);

      // Act
      const result = await repository.update(mockSignatureId, {
        status: "SIGNED",
        positionX: 50,
        accessCode: "NEW-CODE",
      });

      // Assert
      expect(result).toEqual(updatedRecord);
      expect(mockPrisma.signatureGroup.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockSignatureId },
          data: expect.objectContaining({
            status: "SIGNED",
            signedAt: expect.any(Date),
            accessCode: "NEW-CODE",
          }),
        })
      );
    });

    it("Boundary Case: mengembalikan null jika record tidak ada (P2025)", async () => {
      // Arrange
      const p2025Error = new Error("Record not found");
      p2025Error.code = "P2025";
      mockPrisma.signatureGroup.update.mockRejectedValue(p2025Error);

      // Act
      const result = await repository.update("non-existent", { status: "DRAFT" });

      // Assert
      expect(result).toBeNull();
    });

    it("Negative Path: melempar error tak terduga selain P2025", async () => {
      // Arrange
      mockPrisma.signatureGroup.update.mockRejectedValue(new Error("Database disconnected"));

      // Act & Assert
      await expect(repository.update(mockSignatureId, {})).rejects.toThrow("Database disconnected");
    });
  });

  describe("delete & deleteDrafts", () => {
    it("Happy Path: delete berhasil mengembalikan { count: 1 }", async () => {
      // Arrange
      mockPrisma.signatureGroup.delete.mockResolvedValue({ id: mockSignatureId });

      // Act
      const result = await repository.delete(mockSignatureId);

      // Assert
      expect(result).toEqual({ count: 1 });
    });

    it("Boundary Case: delete mengembalikan { count: 0 } saat record tidak ada (P2025)", async () => {
      // Arrange
      const p2025 = new Error("Not found");
      p2025.code = "P2025";
      mockPrisma.signatureGroup.delete.mockRejectedValue(p2025);

      // Act
      const result = await repository.delete("missing-id");

      // Assert
      expect(result).toEqual({ count: 0 });
    });

    it("Happy Path: deleteDrafts menghapus seluruh draft user pada dokumen tertentu", async () => {
      // Arrange
      mockPrisma.signatureGroup.deleteMany.mockResolvedValue({ count: 2 });

      // Act
      const result = await repository.deleteDrafts(mockDocId, mockUserId);

      // Assert
      expect(result).toEqual({ count: 2 });
      expect(mockPrisma.signatureGroup.deleteMany).toHaveBeenCalledWith({
        where: {
          signerId: mockUserId,
          status: "DRAFT",
          documentVersion: { documentId: mockDocId },
        },
      });
    });

    it("Happy Path: deleteBySignerAndVersion membersihkan signatures versi tertentu", async () => {
      // Arrange
      mockPrisma.signatureGroup.deleteMany.mockResolvedValue({ count: 1 });

      // Act
      const result = await repository.deleteBySignerAndVersion(mockUserId, mockVersionId);

      // Assert
      expect(result).toEqual({ count: 1 });
      expect(mockPrisma.signatureGroup.deleteMany).toHaveBeenCalledWith({
        where: { documentVersionId: mockVersionId, signerId: mockUserId },
      });
    });
  });

  describe("signWithTransaction", () => {
    it("Happy Path: berhasil menandatangani dokumen grup secara atomik dengan draft yang sudah ada", async () => {
      // Arrange
      const existingDraftId = "draft-111";
      const updatedSignature = { id: existingDraftId, status: "SIGNED" };
      mockTx.signatureGroup.update.mockResolvedValue(updatedSignature);
      mockTx.groupDocumentSigner.updateMany.mockResolvedValue({ count: 1 });
      mockTx.groupDocumentSigner.count.mockResolvedValue(0); // Semua sudah tanda tangan

      // Act
      const result = await repository.signWithTransaction({
        documentId: mockDocId,
        userId: mockUserId,
        existingSignatureId: existingDraftId,
        payload: {
          positionX: 10,
          positionY: 20,
          width: 100,
          height: 50,
          pageNumber: 1,
          signatureImageUrl: "https://b2.com/sig.png",
          accessCode: "AC1234",
        },
      });

      // Assert
      expect(result.finalSignature).toEqual(updatedSignature);
      expect(result.pendingCount).toBe(0);
      expect(mockTx.signatureGroup.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: existingDraftId },
          data: expect.objectContaining({
            status: "SIGNED",
            signedAt: expect.any(Date),
            accessCode: "AC1234",
          }),
        })
      );
      expect(mockTx.groupDocumentSigner.updateMany).toHaveBeenCalledWith({
        where: { documentId: mockDocId, userId: mockUserId, status: "PENDING" },
        data: { status: "SIGNED", signatureGroupId: existingDraftId },
      });
    });

    it("Happy Path: berhasil menandatangani dokumen grup secara atomik tanpa draft (create baru)", async () => {
      // Arrange
      const createdSignature = { id: "new-sig-999", status: "SIGNED" };
      mockTx.signatureGroup.create.mockResolvedValue(createdSignature);
      mockTx.groupDocumentSigner.updateMany.mockResolvedValue({ count: 1 });
      mockTx.groupDocumentSigner.count.mockResolvedValue(1); // Masih ada 1 orang belum

      // Act
      const result = await repository.signWithTransaction({
        documentId: mockDocId,
        userId: mockUserId,
        existingSignatureId: null,
        payload: {
          documentVersionId: mockVersionId,
          pageNumber: 1,
          positionX: 50,
          positionY: 50,
        },
      });

      // Assert
      expect(result.finalSignature).toEqual(createdSignature);
      expect(result.pendingCount).toBe(1);
      expect(mockTx.signatureGroup.create).toHaveBeenCalled();
    });

    it("Negative Path: melempar BadRequest jika signer sudah berstatus SIGNED atau bukan signer aktif (count = 0)", async () => {
      // Arrange
      mockTx.signatureGroup.create.mockResolvedValue({ id: "new-sig" });
      mockTx.groupDocumentSigner.updateMany.mockResolvedValue({ count: 0 }); // Gagal lock signer

      // Act & Assert
      await expect(
        repository.signWithTransaction({
          documentId: mockDocId,
          userId: mockUserId,
          existingSignatureId: null,
          payload: { documentVersionId: mockVersionId, pageNumber: 1 },
        })
      ).rejects.toThrow("Anda sudah menandatangani atau bukan signer aktif untuk dokumen ini.");
    });

    it("Negative Path: melempar BadRequest jika documentId bukan UUID valid", async () => {
      await expect(
        repository.signWithTransaction({
          documentId: "invalid-doc-id",
          userId: mockUserId,
          existingSignatureId: null,
          payload: { documentVersionId: mockVersionId, pageNumber: 1 },
        })
      ).rejects.toThrow("Format 'documentId' tidak valid.");
    });
  });
});
