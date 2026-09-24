import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupDocumentSignerUseCases } from "../../../../src/application/group-documents/GroupDocumentSignerUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import DocumentError from "../../../../src/errors/DocumentError.js";
import { DOCUMENT_STATUS } from "../../../../src/config/constants.js";

describe("GroupDocumentSignerUseCases", () => {
  let useCases;
  let mockContext;

  const mockGroupId = 10;
  const mockDocId = "doc-group-123";
  const mockUserId = "user-admin-1";

  beforeEach(() => {
    mockContext = {
      documentRepository: {
        findById: jest.fn(),
        update: jest.fn(),
      },
      groupDocumentPolicy: {
        assertCanUpdateSigners: jest.fn().mockResolvedValue(),
      },
      groupDocumentWorkflowRepository: null,
      groupDocumentSignerRepository: {
        findAllByDocumentId: jest.fn(),
        replacePendingSigners: jest.fn().mockResolvedValue(),
      },
      _notifySignersBestEffort: jest.fn().mockResolvedValue(),
      _validateSignerMembership: jest.fn().mockResolvedValue(),
      _emitToGroup: jest.fn(),
      _invalidateGroupDocumentMutationCache: jest.fn().mockResolvedValue(),
    };

    useCases = new GroupDocumentSignerUseCases(mockContext);
  });

  describe("updateGroupDocumentSigners", () => {
    it("Happy Path: berhasil update signers via groupDocumentWorkflowRepository jika tersedia", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId, title: "Kontrak Vendor" };
      mockContext.documentRepository.findById.mockResolvedValue(mockDoc);

      const updatedDoc = { ...mockDoc, status: DOCUMENT_STATUS.PENDING };
      mockContext.groupDocumentWorkflowRepository = {
        replaceSignersAndStatusAtomic: jest.fn().mockResolvedValue({
          updatedDoc,
          toAdd: ["user-signer-2"],
        }),
      };

      // Act
      const result = await useCases.updateGroupDocumentSigners(
        mockGroupId,
        mockDocId,
        mockUserId,
        ["user-signer-2"]
      );

      // Assert
      expect(mockContext.documentRepository.findById).toHaveBeenCalledWith(mockDocId, mockUserId);
      expect(mockContext.groupDocumentPolicy.assertCanUpdateSigners).toHaveBeenCalledWith(
        mockDoc,
        mockUserId
      );
      expect(
        mockContext.groupDocumentWorkflowRepository.replaceSignersAndStatusAtomic
      ).toHaveBeenCalledWith({
        groupId: mockGroupId,
        documentId: mockDocId,
        newUserIds: ["user-signer-2"],
      });
      expect(mockContext._notifySignersBestEffort).toHaveBeenCalledWith(
        ["user-signer-2"],
        "Kontrak Vendor",
        undefined
      );
      expect(mockContext._emitToGroup).toHaveBeenCalledWith(
        mockGroupId,
        "group_document_update",
        expect.objectContaining({ action: "signer_update", documentId: mockDocId })
      );
      expect(mockContext._invalidateGroupDocumentMutationCache).toHaveBeenCalledWith(mockGroupId);
      expect(result).toEqual(updatedDoc);
    });

    it("Happy Path: berhasil update signers fallback repo manual (tambah signer baru dan hapus pending)", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId, title: "MoU" };
      mockContext.documentRepository.findById.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findAllByDocumentId.mockResolvedValue([
        { userId: "signer-old-pending", status: "PENDING", user: { name: "Budi" } },
      ]);
      mockContext.documentRepository.update.mockResolvedValue({
        ...mockDoc,
        status: DOCUMENT_STATUS.PENDING,
      });

      // Act
      const result = await useCases.updateGroupDocumentSigners(
        mockGroupId,
        mockDocId,
        mockUserId,
        ["signer-new-1"]
      );

      // Assert
      expect(mockContext._validateSignerMembership).toHaveBeenCalledWith(mockGroupId, [
        "signer-new-1",
      ]);
      expect(
        mockContext.groupDocumentSignerRepository.replacePendingSigners
      ).toHaveBeenCalledWith(mockDocId, ["signer-old-pending"], ["signer-new-1"]);
      expect(mockContext.documentRepository.update).toHaveBeenCalledWith(mockDocId, {
        status: DOCUMENT_STATUS.PENDING,
      });
      expect(result.status).toBe(DOCUMENT_STATUS.PENDING);
    });

    it("Negative Path: melempar NotFound jika dokumen tidak ada atau bukan milik grup yang diminta", async () => {
      // Arrange: Dokumen milik grup 999, tapi request untuk grup 10
      mockContext.documentRepository.findById.mockResolvedValue({
        id: mockDocId,
        groupId: 999,
      });

      // Act & Assert
      await expect(
        useCases.updateGroupDocumentSigners(mockGroupId, mockDocId, mockUserId, ["user-1"])
      ).rejects.toThrow(DocumentError);

      expect(mockContext.groupDocumentPolicy.assertCanUpdateSigners).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar Forbidden/Error jika policy assertCanUpdateSigners menolak request", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId };
      mockContext.documentRepository.findById.mockResolvedValue(mockDoc);
      mockContext.groupDocumentPolicy.assertCanUpdateSigners.mockRejectedValue(
        CommonError.Forbidden("Hanya pengunggah atau admin grup yang dapat mengubah penanda tangan.")
      );

      // Act & Assert
      await expect(
        useCases.updateGroupDocumentSigners(mockGroupId, mockDocId, mockUserId, ["user-1"])
      ).rejects.toThrow(CommonError);

      expect(mockContext.groupDocumentSignerRepository.replacePendingSigners).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar BadRequest jika mencoba menghapus signer yang sudah menandatangani (SIGNED)", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId };
      mockContext.documentRepository.findById.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findAllByDocumentId.mockResolvedValue([
        { userId: "signer-already-signed", status: "SIGNED", user: { name: "Ahmad" } },
      ]);

      // Act & Assert (newUserIds tidak mengikutsertakan signer-already-signed -> mencoba remove)
      await expect(
        useCases.updateGroupDocumentSigners(mockGroupId, mockDocId, mockUserId, ["signer-other"])
      ).rejects.toThrow("User Ahmad sudah tanda tangan.");

      expect(mockContext.groupDocumentSignerRepository.replacePendingSigners).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar error jika signer baru yang ditambahkan bukan anggota grup", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId };
      mockContext.documentRepository.findById.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findAllByDocumentId.mockResolvedValue([]);
      mockContext._validateSignerMembership.mockRejectedValue(
        CommonError.Forbidden("User bukan anggota grup ini.")
      );

      // Act & Assert
      await expect(
        useCases.updateGroupDocumentSigners(mockGroupId, mockDocId, mockUserId, ["non-member-user"])
      ).rejects.toThrow(CommonError);

      expect(mockContext.groupDocumentSignerRepository.replacePendingSigners).not.toHaveBeenCalled();
    });

    it("Boundary Case: mengosongkan seluruh signer mengubah status dokumen menjadi DRAFT", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId };
      mockContext.documentRepository.findById.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findAllByDocumentId.mockResolvedValue([
        { userId: "old-signer", status: "PENDING" },
      ]);
      mockContext.documentRepository.update.mockResolvedValue({
        ...mockDoc,
        status: DOCUMENT_STATUS.DRAFT,
      });

      // Act
      const result = await useCases.updateGroupDocumentSigners(
        mockGroupId,
        mockDocId,
        mockUserId,
        [] // empty array
      );

      // Assert
      expect(mockContext.documentRepository.update).toHaveBeenCalledWith(mockDocId, {
        status: DOCUMENT_STATUS.DRAFT,
      });
      expect(result.status).toBe(DOCUMENT_STATUS.DRAFT);
    });
  });
});
