import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { PrismaGroupDocumentWorkflowRepository } from "../../../../../src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js";
import CommonError from "../../../../../src/errors/CommonError.js";
import DocumentError from "../../../../../src/errors/DocumentError.js";
import { DOCUMENT_STATUS } from "../../../../../src/config/constants.js";

describe("PrismaGroupDocumentWorkflowRepository", () => {
  let repository;
  let mockPrisma;
  let mockTx;

  const mockGroupId = 10;
  const mockDocId = "11111111-1111-4111-8111-111111111111";
  const mockUserId = "user-uploader-1";
  const mockVersionId = "ver-111";

  beforeEach(() => {
    mockTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
      groupMember: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
      },
      document: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      documentVersion: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
      },
      groupDocumentSigner: {
        findMany: jest.fn(),
        createMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      signatureGroup: {
        findFirst: jest.fn(),
        updateMany: jest.fn(),
      },
    };

    mockPrisma = {
      $transaction: jest.fn(async (cb) => cb(mockTx)),
    };

    repository = new PrismaGroupDocumentWorkflowRepository(mockPrisma);
  });

  describe("constructor", () => {
    it("Negative Path: melempar InternalServerError jika Prisma client null", () => {
      expect(() => new PrismaGroupDocumentWorkflowRepository(null)).toThrow(
        "Prisma Client required."
      );
    });
  });

  describe("createGroupDocumentAtomic", () => {
    it("Happy Path: berhasil membuat dokumen grup dengan penanda tangan (PENDING)", async () => {
      // Arrange
      mockTx.groupMember.findFirst.mockResolvedValue({ id: 1, role: "member" });
      mockTx.groupMember.findMany.mockResolvedValue([{ userId: "signer-1" }]);
      mockTx.document.create.mockResolvedValue({ id: mockDocId, title: "Kontrak" });
      mockTx.documentVersion.create.mockResolvedValue({ id: mockVersionId });
      mockTx.document.update.mockResolvedValue({
        id: mockDocId,
        title: "Kontrak",
        currentVersionId: mockVersionId,
        status: DOCUMENT_STATUS.PENDING,
      });

      // Act
      const result = await repository.createGroupDocumentAtomic({
        userId: mockUserId,
        groupId: mockGroupId,
        title: "Kontrak",
        url: "https://b2.com/doc.pdf",
        hash: "hash-123",
        signerUserIds: ["signer-1"],
        maxFiles: 50,
      });

      // Assert
      expect(result.id).toBe(mockDocId);
      expect(mockTx.document.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: mockUserId,
          groupId: mockGroupId,
          title: "Kontrak",
          status: DOCUMENT_STATUS.PENDING,
        }),
      });
      expect(mockTx.groupDocumentSigner.createMany).toHaveBeenCalledWith({
        data: [{ documentId: mockDocId, userId: "signer-1", status: "PENDING" }],
        skipDuplicates: true,
      });
      expect(mockTx.document.update).toHaveBeenCalledWith({
        where: { id: mockDocId },
        data: { currentVersionId: mockVersionId },
        include: { currentVersion: true },
      });
    });

    it("Happy Path: berhasil membuat dokumen grup tanpa penanda tangan (status DRAFT)", async () => {
      // Arrange
      mockTx.groupMember.findFirst.mockResolvedValue({ id: 1, role: "member" });
      mockTx.document.create.mockResolvedValue({ id: mockDocId, title: "Draft Doc" });
      mockTx.documentVersion.create.mockResolvedValue({ id: mockVersionId });
      mockTx.document.update.mockResolvedValue({
        id: mockDocId,
        title: "Draft Doc",
        currentVersionId: mockVersionId,
        status: DOCUMENT_STATUS.DRAFT,
      });

      // Act
      const result = await repository.createGroupDocumentAtomic({
        userId: mockUserId,
        groupId: mockGroupId,
        title: "Draft Doc",
        url: "https://b2.com/draft.pdf",
        hash: "hash-456",
        signerUserIds: [],
      });

      // Assert
      expect(result.status).toBe(DOCUMENT_STATUS.DRAFT);
      expect(mockTx.groupDocumentSigner.createMany).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar Forbidden jika uploader bukan anggota grup", async () => {
      // Arrange
      mockTx.groupMember.findFirst.mockResolvedValue(null);

      // Act & Assert
      await expect(
        repository.createGroupDocumentAtomic({
          userId: mockUserId,
          groupId: mockGroupId,
          title: "Dokumen",
          url: "https://b2.com/doc.pdf",
          hash: "hash-123",
        })
      ).rejects.toThrow("Anda bukan anggota grup ini.");
    });

    it("Negative Path: melempar Forbidden jika kapasitas grup penuh", async () => {
      // Arrange
      mockTx.groupMember.findFirst.mockResolvedValue({ id: 1 });
      mockTx.document.count.mockResolvedValue(10); // Kapasitas 10

      // Act & Assert
      await expect(
        repository.createGroupDocumentAtomic({
          userId: mockUserId,
          groupId: mockGroupId,
          title: "Dokumen",
          url: "https://b2.com/doc.pdf",
          hash: "hash-123",
          maxFiles: 10,
        })
      ).rejects.toThrow("Kapasitas grup penuh.");
    });

    it("Negative Path: melempar DuplicateTitle jika judul sudah dipakai di grup", async () => {
      // Arrange
      mockTx.groupMember.findFirst.mockResolvedValue({ id: 1 });
      mockTx.document.findFirst.mockResolvedValue({ id: "doc-exist" });

      // Act & Assert
      await expect(
        repository.createGroupDocumentAtomic({
          userId: mockUserId,
          groupId: mockGroupId,
          title: "Judul Sama",
          url: "https://b2.com/doc.pdf",
          hash: "hash-unique",
        })
      ).rejects.toThrow(DocumentError);
    });

    it("Negative Path: melempar AlreadyExists jika hash file sudah ada di grup", async () => {
      // Arrange
      mockTx.groupMember.findFirst.mockResolvedValue({ id: 1 });
      mockTx.document.findFirst.mockResolvedValue(null);
      mockTx.documentVersion.findFirst.mockResolvedValue({ id: "version-exist" });

      // Act & Assert
      await expect(
        repository.createGroupDocumentAtomic({
          userId: mockUserId,
          groupId: mockGroupId,
          title: "Judul Baru",
          url: "https://b2.com/doc.pdf",
          hash: "hash-duplikat",
        })
      ).rejects.toThrow(DocumentError);
    });

    it("Negative Path: melempar BadRequest jika salah satu calon signer bukan anggota grup", async () => {
      // Arrange
      mockTx.groupMember.findFirst.mockResolvedValue({ id: 1 });
      mockTx.document.findFirst.mockResolvedValue(null);
      mockTx.documentVersion.findFirst.mockResolvedValue(null);
      mockTx.groupMember.findMany.mockResolvedValue([{ userId: "signer-valid" }]);

      // Act & Assert
      await expect(
        repository.createGroupDocumentAtomic({
          userId: mockUserId,
          groupId: mockGroupId,
          title: "Judul Valid",
          url: "https://b2.com/doc.pdf",
          hash: "hash-valid",
          signerUserIds: ["signer-valid", "signer-bukan-anggota"],
        })
      ).rejects.toThrow("Penanda tangan berikut bukan anggota grup ini");
    });
  });

  describe("assignToGroupAtomic", () => {
    it("Happy Path: berhasil memindahkan dokumen draft pribadi ke grup", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        userId: mockUserId,
        title: "Dokumen Pribadi",
        status: DOCUMENT_STATUS.DRAFT,
        currentVersion: { hash: "hash-pribadi" },
      });
      mockTx.groupMember.findFirst.mockResolvedValue({ id: 1 });
      mockTx.document.update.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.DRAFT,
      });

      // Act
      const result = await repository.assignToGroupAtomic({
        documentId: mockDocId,
        groupId: mockGroupId,
        userId: mockUserId,
      });

      // Assert
      expect(result.groupId).toBe(mockGroupId);
      expect(mockTx.document.update).toHaveBeenCalledWith({
        where: { id: mockDocId },
        data: { groupId: mockGroupId, status: DOCUMENT_STATUS.DRAFT },
        include: { currentVersion: true },
      });
    });

    it("Negative Path: melempar NotFound jika dokumen tidak ditemukan", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue(null);

      // Act & Assert
      await expect(
        repository.assignToGroupAtomic({
          documentId: mockDocId,
          groupId: mockGroupId,
          userId: mockUserId,
        })
      ).rejects.toThrow(DocumentError);
    });

    it("Negative Path: melempar Forbidden jika bukan pemilik dokumen", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        userId: "other-user",
        status: DOCUMENT_STATUS.DRAFT,
      });

      // Act & Assert
      await expect(
        repository.assignToGroupAtomic({
          documentId: mockDocId,
          groupId: mockGroupId,
          userId: mockUserId,
        })
      ).rejects.toThrow("Hanya pemilik dokumen yang dapat memindahkan dokumen ke grup.");
    });

    it("Negative Path: melempar BadRequest jika dokumen bukan berstatus draft", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        userId: mockUserId,
        status: DOCUMENT_STATUS.COMPLETED,
      });

      // Act & Assert
      await expect(
        repository.assignToGroupAtomic({
          documentId: mockDocId,
          groupId: mockGroupId,
          userId: mockUserId,
        })
      ).rejects.toThrow("Hanya dokumen draft yang bisa dipindahkan.");
    });
  });

  describe("unassignFromGroupAtomic", () => {
    it("Happy Path: berhasil melepaskan dokumen dari grup dan menghapus signer", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        userId: mockUserId,
        title: "Dokumen",
      });
      mockTx.groupDocumentSigner.findMany.mockResolvedValue([
        { userId: "signer-1", status: "PENDING" },
      ]);
      mockTx.document.update.mockResolvedValue({
        id: mockDocId,
        groupId: null,
        status: DOCUMENT_STATUS.DRAFT,
      });

      // Act
      const result = await repository.unassignFromGroupAtomic({
        groupId: mockGroupId,
        documentId: mockDocId,
      });

      // Assert
      expect(result.groupId).toBeNull();
      expect(mockTx.groupDocumentSigner.deleteMany).toHaveBeenCalledWith({
        where: { documentId: mockDocId },
      });
    });

    it("Negative Path: melempar BadRequest jika ada penanda tangan yang sudah tanda tangan (SIGNED)", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        userId: mockUserId,
        title: "Dokumen",
      });
      mockTx.groupDocumentSigner.findMany.mockResolvedValue([
        { userId: "signer-1", status: "SIGNED", user: { name: "Ahmad" } },
      ]);

      // Act & Assert
      await expect(
        repository.unassignFromGroupAtomic({
          groupId: mockGroupId,
          documentId: mockDocId,
        })
      ).rejects.toThrow("karena signer Ahmad sudah tanda tangan.");
    });
  });

  describe("replaceSignersAndStatusAtomic", () => {
    it("Happy Path: berhasil memperbarui daftar signer dengan menghapus dan menambah atomik", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.PENDING,
      });
      mockTx.groupMember.findMany.mockResolvedValue([{ userId: "signer-2" }]);
      mockTx.groupDocumentSigner.findMany.mockResolvedValue([
        { userId: "signer-1", status: "PENDING" },
      ]);
      mockTx.document.update.mockResolvedValue({
        id: mockDocId,
        status: DOCUMENT_STATUS.PENDING,
      });

      // Act
      const result = await repository.replaceSignersAndStatusAtomic({
        groupId: mockGroupId,
        documentId: mockDocId,
        newUserIds: ["signer-2"],
      });

      // Assert
      expect(result.toAdd).toEqual(["signer-2"]);
      expect(result.toRemove).toEqual(["signer-1"]);
      expect(mockTx.groupDocumentSigner.deleteMany).toHaveBeenCalledWith({
        where: {
          documentId: mockDocId,
          userId: { in: ["signer-1"] },
          status: "PENDING",
        },
      });
      expect(mockTx.groupDocumentSigner.createMany).toHaveBeenCalledWith({
        data: [{ documentId: mockDocId, userId: "signer-2", status: "PENDING" }],
        skipDuplicates: true,
      });
    });

    it("Negative Path: melempar Conflict jika dokumen sedang dalam status FINALIZING", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.FINALIZING,
      });

      // Act & Assert
      await expect(
        repository.replaceSignersAndStatusAtomic({
          groupId: mockGroupId,
          documentId: mockDocId,
          newUserIds: ["s1"],
        })
      ).rejects.toThrow("Dokumen sedang dalam proses finalisasi");
    });

    it("Negative Path: melempar BadRequest jika mencoba menghapus signer yang sudah SIGNED", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.PENDING,
      });
      mockTx.groupMember.findMany.mockResolvedValue([{ userId: "new-signer" }]);
      mockTx.groupDocumentSigner.findMany.mockResolvedValue([
        { userId: "signed-signer", status: "SIGNED", user: { name: "Bambang" } },
      ]);

      // Act & Assert
      await expect(
        repository.replaceSignersAndStatusAtomic({
          groupId: mockGroupId,
          documentId: mockDocId,
          newUserIds: ["new-signer"],
        })
      ).rejects.toThrow("User Bambang sudah tanda tangan.");
    });
  });

  describe("finalizeGroupOutcomeAtomic", () => {
    it("Happy Path: mengembalikan dokumen jika sudah COMPLETED (idempotent replay)", async () => {
      // Arrange
      const existingDoc = {
        id: mockDocId,
        groupId: mockGroupId,
        currentVersionId: mockVersionId,
        status: DOCUMENT_STATUS.COMPLETED,
      };
      mockTx.document.findUnique.mockResolvedValue(existingDoc);
      mockTx.documentVersion.findUnique.mockResolvedValue({ id: mockVersionId, url: "https://b2.com/final.pdf" });

      // Act
      const result = await repository.finalizeGroupOutcomeAtomic({
        documentId: mockDocId,
        groupId: mockGroupId,
        userId: mockUserId,
        publicUrl: "https://b2.com/final.pdf",
        signedFileHash: "signed-hash-1",
      });

      // Assert
      expect(result.document.status).toBe(DOCUMENT_STATUS.COMPLETED);
    });

    it("Happy Path: berhasil membuat versi baru dan menandai dokumen COMPLETED", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.PENDING,
      });
      mockTx.documentVersion.findFirst.mockResolvedValueOnce(null); // belum ada versi signedFileHash
      mockTx.documentVersion.findFirst.mockResolvedValueOnce({ versionNumber: 1 }); // lastVersion
      mockTx.documentVersion.create.mockResolvedValue({
        id: "v2",
        url: "https://b2.com/final2.pdf",
        versionNumber: 2,
      });
      mockTx.document.update.mockResolvedValue({
        id: mockDocId,
        status: DOCUMENT_STATUS.COMPLETED,
        currentVersionId: "v2",
      });

      // Act
      const result = await repository.finalizeGroupOutcomeAtomic({
        documentId: mockDocId,
        groupId: mockGroupId,
        userId: mockUserId,
        publicUrl: "https://b2.com/final2.pdf",
        signedFileHash: "signed-hash-new",
        accessCode: "AC9999",
      });

      // Assert
      expect(result.document.status).toBe(DOCUMENT_STATUS.COMPLETED);
      expect(mockTx.document.update).toHaveBeenCalledWith({
        where: { id: mockDocId },
        data: expect.objectContaining({
          currentVersionId: "v2",
          status: DOCUMENT_STATUS.COMPLETED,
        }),
      });
    });

    it("Negative Path: melempar Conflict jika signedFileHash sudah dipakai oleh dokumen lain", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.PENDING,
      });
      mockTx.documentVersion.findFirst.mockResolvedValue({
        id: "other-v",
        documentId: "other-doc-id",
      });

      // Act & Assert
      await expect(
        repository.finalizeGroupOutcomeAtomic({
          documentId: mockDocId,
          groupId: mockGroupId,
          userId: mockUserId,
          publicUrl: "https://b2.com/final.pdf",
          signedFileHash: "conflict-hash",
        })
      ).rejects.toThrow("signedFileHash sudah dipakai oleh dokumen lain.");
    });

    it("Negative Path: melempar InternalServerError jika publicUrl atau signedFileHash kosong", async () => {
      // Arrange
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.PENDING,
      });

      // Act & Assert
      await expect(
        repository.finalizeGroupOutcomeAtomic({
          documentId: mockDocId,
          groupId: mockGroupId,
          userId: mockUserId,
          publicUrl: null,
          signedFileHash: null,
        })
      ).rejects.toThrow("publicUrl dan signedFileHash wajib untuk outcome group finalize.");
    });

    it("Batch 2C: melempar Conflict jika currentVersionId berubah dari expectedSourceVersionId", async () => {
      mockTx.document.findUnique.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.PENDING,
        currentVersionId: "ver-newer",
        deletedAt: null,
        expiresAt: null,
      });

      await expect(
        repository.finalizeGroupOutcomeAtomic({
          documentId: mockDocId,
          groupId: mockGroupId,
          userId: mockUserId,
          publicUrl: "https://b2.com/final.pdf",
          signedFileHash: "hash-new",
          expectedSourceVersionId: "ver-old",
        })
      ).rejects.toThrow("Versi dokumen sumber sudah berubah");
      expect(mockTx.documentVersion.create).not.toHaveBeenCalled();
    });

    it("Batch 2C: menolak dokumen kedaluwarsa, diarsipkan, atau soft-deleted saat finalisasi", async () => {
      mockTx.document.findUnique.mockResolvedValueOnce({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.PENDING,
        currentVersionId: mockVersionId,
        deletedAt: null,
        expiresAt: new Date(Date.now() - 60_000),
      });
      await expect(
        repository.finalizeGroupOutcomeAtomic({
          documentId: mockDocId,
          groupId: mockGroupId,
          userId: mockUserId,
          publicUrl: "https://b2.com/final.pdf",
          signedFileHash: "hash-1",
          expectedSourceVersionId: mockVersionId,
        })
      ).rejects.toThrow("kedaluwarsa");

      mockTx.document.findUnique.mockResolvedValueOnce({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.ARCHIVED,
        currentVersionId: mockVersionId,
        deletedAt: null,
        expiresAt: null,
      });
      await expect(
        repository.finalizeGroupOutcomeAtomic({
          documentId: mockDocId,
          groupId: mockGroupId,
          userId: mockUserId,
          publicUrl: "https://b2.com/final.pdf",
          signedFileHash: "hash-2",
          expectedSourceVersionId: mockVersionId,
        })
      ).rejects.toThrow("tidak dapat difinalisasi");

      mockTx.document.findUnique.mockResolvedValueOnce({
        id: mockDocId,
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.PENDING,
        currentVersionId: mockVersionId,
        deletedAt: new Date(),
        expiresAt: null,
      });
      await expect(
        repository.finalizeGroupOutcomeAtomic({
          documentId: mockDocId,
          groupId: mockGroupId,
          userId: mockUserId,
          publicUrl: "https://b2.com/final.pdf",
          signedFileHash: "hash-3",
          expectedSourceVersionId: mockVersionId,
        })
      ).rejects.toThrow(DocumentError);
    });
  });
});
