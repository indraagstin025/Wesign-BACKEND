import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupDocumentLifecycleUseCases } from "../../../../src/application/group-documents/GroupDocumentLifecycleUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import DocumentError from "../../../../src/errors/DocumentError.js";
import { DOCUMENT_STATUS } from "../../../../src/config/constants.js";

describe("GroupDocumentLifecycleUseCases", () => {
  let useCases;
  let mockContext;

  const mockGroupId = 10;
  const mockDocId = "doc-group-123";
  const mockUserId = "user-123";
  const mockVersionId = "ver-456";

  beforeEach(() => {
    mockContext = {
      groupDocumentPolicy: {
        assertCanUploadGroupDocument: jest.fn().mockResolvedValue(),
        assertCanAssignDocumentToGroup: jest.fn().mockResolvedValue(),
        assertCanUnassignDocument: jest.fn().mockResolvedValue(),
        assertNoSignedSignersForUnassign: jest.fn(),
        assertCanDeleteDocument: jest.fn().mockResolvedValue(),
        assertCanRestoreDocument: jest.fn().mockResolvedValue(),
      },
      fileStorage: {
        getPresignedUploadUrl: jest.fn().mockResolvedValue("https://b2.storage/upload-ticket"),
        checkFileExists: jest.fn().mockResolvedValue({ exists: true, contentLength: 1024 * 1024 }),
      },
      documentRepository: {
        findByIdSimple: jest.fn(),
        findGroupDocumentById: jest.fn(),
        createGroupDocument: jest.fn(),
        update: jest.fn(),
        deleteById: jest.fn().mockResolvedValue({ count: 1 }),
        findGroupByTitle: jest.fn().mockResolvedValue(null),
        countByGroupId: jest.fn().mockResolvedValue(0),
        findDeletedById: jest.fn(),
        restore: jest.fn(),
        findDeleted: jest.fn(),
      },
      versionRepository: {
        findGroupByHash: jest.fn().mockResolvedValue(null),
        findMetadataById: jest.fn(),
      },
      groupMemberRepository: {
        findByGroupAndUser: jest.fn().mockResolvedValue({
          userId: mockUserId,
          groupId: mockGroupId,
          role: "admin_group",
          group: { name: "Tim Legal" },
        }),
      },
      groupDocumentSignerRepository: {
        findAllByDocumentId: jest.fn().mockResolvedValue([]),
        deleteByDocumentId: jest.fn().mockResolvedValue({ count: 1 }),
        createSigners: jest.fn().mockResolvedValue(),
      },
      groupDocumentWorkflowRepository: null,
      _validateSignerMembership: jest.fn().mockResolvedValue(),
      _safeDeleteUploadedFile: jest.fn().mockResolvedValue(),
      _processDocumentUpload: jest.fn(),
      _notifySignersBestEffort: jest.fn().mockResolvedValue(),
      _emitToGroup: jest.fn(),
      _invalidateGroupDocumentMutationCache: jest.fn().mockResolvedValue(),
    };

    useCases = new GroupDocumentLifecycleUseCases(mockContext);
  });

  describe("getGroupDocumentPresignedUrl", () => {
    it("Happy Path: berhasil membuat presigned upload URL untuk file PDF", async () => {
      // Act
      const result = await useCases.getGroupDocumentPresignedUrl(
        mockUserId,
        mockGroupId,
        "laporan.pdf",
        "application/pdf"
      );

      // Assert
      expect(mockContext.groupDocumentPolicy.assertCanUploadGroupDocument).toHaveBeenCalledWith(
        mockGroupId,
        mockUserId
      );
      expect(mockContext.fileStorage.getPresignedUploadUrl).toHaveBeenCalled();
      expect(result.uploadUrl).toBe("https://b2.storage/upload-ticket");
      expect(result.filePath).toContain(`documents/${mockUserId}/`);
    });

    it("Negative Path: melempar BadRequest jika ekstensi file bukan PDF", async () => {
      // Act & Assert
      await expect(
        useCases.getGroupDocumentPresignedUrl(mockUserId, mockGroupId, "script.exe")
      ).rejects.toThrow("Hanya file PDF yang diperbolehkan.");
    });
  });

  describe("confirmGroupDocumentDirectUpload", () => {
    it("Happy Path: berhasil mengonfirmasi direct upload file yang valid di cloud", async () => {
      // Arrange
      const filePath = `documents/${mockUserId}/12345-file.pdf`;
      const createdDoc = { id: mockDocId, title: "Laporan Q3" };
      mockContext.documentRepository.createGroupDocument.mockResolvedValue(createdDoc);

      // Act
      const result = await useCases.confirmGroupDocumentDirectUpload(mockUserId, mockGroupId, {
        filePath,
        title: "Laporan Q3",
        signerUserIds: ["user-2"],
        hash: "hash-123",
      });

      // Assert
      expect(mockContext.fileStorage.checkFileExists).toHaveBeenCalledWith(filePath);
      expect(mockContext.documentRepository.createGroupDocument).toHaveBeenCalledWith(
        mockUserId,
        mockGroupId,
        "Laporan Q3",
        filePath,
        "hash-123",
        ["user-2"]
      );
      expect(mockContext._invalidateGroupDocumentMutationCache).toHaveBeenCalledWith(mockGroupId);
      expect(result).toEqual(createdDoc);
    });

    it("Security Check: melempar Forbidden jika path upload tidak diawali dengan ID user (Anti-Path Traversal / BOLA)", async () => {
      // Arrange: mencoba menggunakan file milik user lain
      const maliciousPath = "documents/other-user-999/secret.pdf";

      // Act & Assert
      await expect(
        useCases.confirmGroupDocumentDirectUpload(mockUserId, mockGroupId, {
          filePath: maliciousPath,
          title: "Stolen Doc",
        })
      ).rejects.toThrow("Akses path dokumen tidak valid.");

      expect(mockContext.fileStorage.checkFileExists).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar BadRequest jika file belum benar-benar ada di cloud storage", async () => {
      // Arrange
      mockContext.fileStorage.checkFileExists.mockResolvedValue({ exists: false });

      // Act & Assert
      await expect(
        useCases.confirmGroupDocumentDirectUpload(mockUserId, mockGroupId, {
          filePath: `documents/${mockUserId}/ghost.pdf`,
          title: "Ghost Doc",
        })
      ).rejects.toThrow("File dokumen belum terunggah ke penyimpanan cloud.");
    });
  });

  describe("assignDocumentToGroup & unassignDocumentFromGroup", () => {
    it("assignDocumentToGroup: berhasil memindahkan dokumen DRAFT ke grup", async () => {
      // Arrange
      const draftDoc = { id: mockDocId, userId: mockUserId, status: DOCUMENT_STATUS.DRAFT, title: "Draft Doc" };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(draftDoc);
      mockContext.documentRepository.update.mockResolvedValue({ ...draftDoc, groupId: mockGroupId, status: DOCUMENT_STATUS.PENDING });

      // Act
      const result = await useCases.assignDocumentToGroup(mockDocId, mockGroupId, mockUserId, ["signer-1"]);

      // Assert
      expect(mockContext.groupDocumentPolicy.assertCanAssignDocumentToGroup).toHaveBeenCalledWith(
        draftDoc,
        mockGroupId,
        mockUserId
      );
      expect(mockContext.documentRepository.update).toHaveBeenCalledWith(mockDocId, {
        groupId: mockGroupId,
        status: DOCUMENT_STATUS.PENDING,
      });
      expect(result.groupId).toBe(mockGroupId);
    });

    it("assignDocumentToGroup: melempar BadRequest jika status dokumen bukan DRAFT", async () => {
      // Arrange
      const pendingDoc = { id: mockDocId, userId: mockUserId, status: DOCUMENT_STATUS.PENDING };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(pendingDoc);

      // Act & Assert
      await expect(
        useCases.assignDocumentToGroup(mockDocId, mockGroupId, mockUserId)
      ).rejects.toThrow("Hanya dokumen draft yang bisa dipindahkan.");
    });

    it("unassignDocumentFromGroup: berhasil membatalkan penugasan dokumen dari grup jika belum ada yang tanda tangan", async () => {
      // Arrange
      const groupDoc = { id: mockDocId, groupId: mockGroupId, title: "Doc In Group" };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(groupDoc);
      mockContext.groupDocumentSignerRepository.findAllByDocumentId.mockResolvedValue([]);
      mockContext.documentRepository.update.mockResolvedValue({ ...groupDoc, groupId: null, status: DOCUMENT_STATUS.DRAFT });

      // Act
      const result = await useCases.unassignDocumentFromGroup(mockGroupId, mockDocId, mockUserId);

      // Assert
      expect(mockContext.groupDocumentPolicy.assertCanUnassignDocument).toHaveBeenCalledWith(groupDoc, mockUserId);
      expect(mockContext.groupDocumentPolicy.assertNoSignedSignersForUnassign).toHaveBeenCalledWith([]);
      expect(mockContext.groupDocumentSignerRepository.deleteByDocumentId).toHaveBeenCalledWith(mockDocId);
      expect(mockContext.documentRepository.update).toHaveBeenCalledWith(mockDocId, {
        groupId: null,
        status: DOCUMENT_STATUS.DRAFT,
      });
      expect(result.groupId).toBeNull();
    });
  });

  describe("deleteGroupDocument & getGroupDocumentDetail", () => {
    it("deleteGroupDocument: berhasil menghapus dokumen grup dengan verifikasi groupId", async () => {
      // Arrange
      const groupDoc = { id: mockDocId, groupId: mockGroupId, title: "To Delete" };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(groupDoc);

      // Act
      const result = await useCases.deleteGroupDocument(mockDocId, mockUserId, mockGroupId);

      // Assert
      expect(mockContext.groupDocumentPolicy.assertCanDeleteDocument).toHaveBeenCalledWith(groupDoc, mockUserId);
      expect(mockContext.documentRepository.deleteById).toHaveBeenCalledWith(mockDocId);
      expect(mockContext._invalidateGroupDocumentMutationCache).toHaveBeenCalledWith(mockGroupId);
      expect(result).toEqual({ message: "Dokumen berhasil dihapus." });
    });

    it("deleteGroupDocument: melempar NotFound jika groupId tidak cocok dengan dokumen (Scope Mismatch)", async () => {
      // Arrange
      const groupDoc = { id: mockDocId, groupId: mockGroupId, title: "To Delete" };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(groupDoc);

      // Act & Assert
      await expect(
        useCases.deleteGroupDocument(mockDocId, mockUserId, 999)
      ).rejects.toThrow("Dokumen tidak ditemukan dalam grup ini.");

      expect(mockContext.documentRepository.deleteById).not.toHaveBeenCalled();
    });

    it("getGroupDocumentDetail: berhasil mengambil detail dokumen jika user anggota grup", async () => {
      // Arrange
      const groupDoc = { id: mockDocId, groupId: mockGroupId, title: "Detail Doc" };
      mockContext.documentRepository.findGroupDocumentById.mockResolvedValue(groupDoc);

      // Act
      const result = await useCases.getGroupDocumentDetail(mockGroupId, mockDocId, mockUserId);

      // Assert
      expect(mockContext.groupMemberRepository.findByGroupAndUser).toHaveBeenCalledWith(mockGroupId, mockUserId);
      expect(mockContext.documentRepository.findGroupDocumentById).toHaveBeenCalled();
      expect(result).toEqual(groupDoc);
    });

    it("getGroupDocumentDetail: melempar Forbidden jika user bukan anggota grup", async () => {
      // Arrange
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.getGroupDocumentDetail(mockGroupId, mockDocId, "stranger-user")
      ).rejects.toThrow("Anda bukan anggota grup ini.");
    });
  });

  describe("restoreGroupDocument", () => {
    it("restoreGroupDocument: berhasil memulihkan dokumen grup dari trash", async () => {
      // Arrange
      const deletedDoc = { id: mockDocId, groupId: mockGroupId, title: "Trash Doc" };
      mockContext.documentRepository.findDeletedById.mockResolvedValue(deletedDoc);
      mockContext.documentRepository.restore.mockResolvedValue({ ...deletedDoc, deletedAt: null });

      // Act
      const result = await useCases.restoreGroupDocument(mockGroupId, mockDocId, mockUserId);

      // Assert
      expect(mockContext.groupDocumentPolicy.assertCanRestoreDocument).toHaveBeenCalledWith(deletedDoc, mockUserId);
      expect(mockContext.documentRepository.restore).toHaveBeenCalledWith(mockDocId);
      expect(mockContext._invalidateGroupDocumentMutationCache).toHaveBeenCalledWith(mockGroupId);
      expect(result.deletedAt).toBeNull();
    });

    it("restoreGroupDocument: melempar NotFound jika dokumen tidak ada di trash", async () => {
      // Arrange
      mockContext.documentRepository.findDeletedById.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.restoreGroupDocument(mockGroupId, mockDocId, mockUserId)
      ).rejects.toThrow(DocumentError);
    });
  });
});
