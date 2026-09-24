import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupDocumentSignatureDraftUseCases } from "../../../../src/application/group-documents/GroupDocumentSignatureDraftUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";

describe("GroupDocumentSignatureDraftUseCases", () => {
  let useCases;
  let mockContext;

  const mockUserId = "user-signer-1";
  const mockDocId = "doc-123";
  const mockVersionId = "ver-456";
  const mockGroupId = 10;
  const mockSignatureId = "sig-draft-789";

  beforeEach(() => {
    mockContext = {
      _validateSignatureImageUrl: jest.fn(),
      _emitToGroup: jest.fn(),
      documentRepository: {
        findByIdSimple: jest.fn(),
      },
      groupDocumentSignerRepository: {
        findPendingByUserAndDoc: jest.fn(),
        updateSignatureId: jest.fn().mockResolvedValue(),
      },
      groupSignatureRepository: {
        findBySignerAndVersion: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateConditional: jest.fn(),
        findOwnershipById: jest.fn(),
        delete: jest.fn(),
      },
    };

    useCases = new GroupDocumentSignatureDraftUseCases(mockContext);
  });

  describe("saveDraft", () => {
    it("Happy Path: berhasil membuat draft baru jika belum ada draft sebelumnya", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, currentVersionId: mockVersionId, status: "pending", groupId: mockGroupId };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({
        id: "req-1",
        userId: mockUserId,
        status: "PENDING",
      });
      mockContext.groupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);

      const createdDraft = { id: mockSignatureId, status: "DRAFT" };
      mockContext.groupSignatureRepository.create.mockResolvedValue(createdDraft);

      const signatureData = {
        signatureImageUrl: "https://b2.storage/sig.png",
        positionX: 100,
        positionY: 150,
        pageNumber: 1,
        width: 120,
        height: 60,
      };

      // Act
      const result = await useCases.saveDraft(mockUserId, mockDocId, signatureData);

      // Assert
      expect(mockContext._validateSignatureImageUrl).toHaveBeenCalledWith(signatureData.signatureImageUrl);
      expect(mockContext.groupSignatureRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: mockUserId,
          documentVersionId: mockVersionId,
          status: "DRAFT",
          positionX: 100,
          positionY: 150,
        })
      );
      expect(mockContext.groupDocumentSignerRepository.updateSignatureId).toHaveBeenCalledWith(
        mockDocId,
        mockUserId,
        mockSignatureId
      );
      expect(mockContext._emitToGroup).toHaveBeenCalledWith(
        mockGroupId,
        "group_document_update",
        expect.objectContaining({ action: "draft_saved", documentId: mockDocId })
      );
      expect(result).toEqual(createdDraft);
    });

    it("Happy Path: meng-update draft yang sudah ada", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, currentVersionId: mockVersionId, status: "pending", groupId: mockGroupId };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({
        id: "req-1",
        userId: mockUserId,
      });
      mockContext.groupSignatureRepository.findBySignerAndVersion.mockResolvedValue({
        id: "existing-draft-id",
      });

      const updatedDraft = { id: "existing-draft-id", status: "DRAFT" };
      mockContext.groupSignatureRepository.update.mockResolvedValue(updatedDraft);

      // Act
      const result = await useCases.saveDraft(mockUserId, mockDocId, {
        signatureImageUrl: "https://b2.storage/sig2.png",
        positionX: 200,
        positionY: 300,
        pageNumber: 2,
      });

      // Assert
      expect(mockContext.groupSignatureRepository.update).toHaveBeenCalledWith(
        "existing-draft-id",
        expect.objectContaining({ positionX: 200, positionY: 300 })
      );
      expect(result).toEqual(updatedDraft);
    });

    it("Negative Path: melempar NotFound jika dokumen tidak ditemukan", async () => {
      // Arrange
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.saveDraft(mockUserId, mockDocId, { signatureImageUrl: "https://url.com" })
      ).rejects.toThrow("Dokumen tidak ditemukan.");
    });

    it("Negative Path: melempar Forbidden jika user tidak terdaftar sebagai pending signer (BOLA)", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, currentVersionId: mockVersionId, status: "pending" };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.saveDraft(mockUserId, mockDocId, { signatureImageUrl: "https://url.com" })
      ).rejects.toThrow("Anda tidak terdaftar sebagai penanda tangan dokumen ini");
    });
  });

  describe("updateDraftPosition", () => {
    it("Happy Path: berhasil update posisi draft", async () => {
      // Arrange
      mockContext.groupSignatureRepository.updateConditional.mockResolvedValue({ count: 1 });

      const positionData = { positionX: 50, positionY: 75, width: 100, height: 50, pageNumber: 1 };

      // Act
      const result = await useCases.updateDraftPosition(mockUserId, mockSignatureId, positionData);

      // Assert
      expect(mockContext.groupSignatureRepository.updateConditional).toHaveBeenCalledWith({
        id: mockSignatureId,
        signerId: mockUserId,
        requireStatus: "DRAFT",
        data: positionData,
      });
      expect(result).toEqual({ id: mockSignatureId, ...positionData });
    });

    it("Negative Path: melempar Forbidden jika signature bukan milik user", async () => {
      // Arrange
      mockContext.groupSignatureRepository.updateConditional.mockResolvedValue({ count: 0 });
      mockContext.groupSignatureRepository.findOwnershipById.mockResolvedValue({
        id: mockSignatureId,
        signerId: "other-signer",
        status: "DRAFT",
      });

      // Act & Assert
      await expect(
        useCases.updateDraftPosition(mockUserId, mockSignatureId, { positionX: 10 })
      ).rejects.toThrow("Anda tidak memiliki izin mengubah posisi tanda tangan ini.");
    });

    it("Negative Path: melempar BadRequest jika tanda tangan sudah final (bukan draft)", async () => {
      // Arrange
      mockContext.groupSignatureRepository.updateConditional.mockResolvedValue({ count: 0 });
      mockContext.groupSignatureRepository.findOwnershipById.mockResolvedValue({
        id: mockSignatureId,
        signerId: mockUserId,
        status: "SIGNED",
      });

      // Act & Assert
      await expect(
        useCases.updateDraftPosition(mockUserId, mockSignatureId, { positionX: 10 })
      ).rejects.toThrow("Tanda tangan final tidak dapat diubah posisinya.");
    });
  });

  describe("deleteDraft", () => {
    it("Happy Path: berhasil menghapus draft milik user", async () => {
      // Arrange
      mockContext.groupSignatureRepository.findOwnershipById.mockResolvedValue({
        id: mockSignatureId,
        signerId: mockUserId,
        status: "DRAFT",
      });
      mockContext.groupSignatureRepository.delete.mockResolvedValue({ count: 1 });

      // Act
      const result = await useCases.deleteDraft(mockUserId, mockSignatureId);

      // Assert
      expect(mockContext.groupSignatureRepository.delete).toHaveBeenCalledWith(mockSignatureId);
      expect(result).toBe(true);
    });

    it("Negative Path: melempar Forbidden jika mencoba menghapus draft milik user lain (BOLA)", async () => {
      // Arrange
      mockContext.groupSignatureRepository.findOwnershipById.mockResolvedValue({
        id: mockSignatureId,
        signerId: "hacked-user",
        status: "DRAFT",
      });

      // Act & Assert
      await expect(useCases.deleteDraft(mockUserId, mockSignatureId)).rejects.toThrow(
        "Anda tidak memiliki izin menghapus tanda tangan ini."
      );
      expect(mockContext.groupSignatureRepository.delete).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar BadRequest jika mencoba menghapus tanda tangan yang sudah final", async () => {
      // Arrange
      mockContext.groupSignatureRepository.findOwnershipById.mockResolvedValue({
        id: mockSignatureId,
        signerId: mockUserId,
        status: "SIGNED",
      });

      // Act & Assert
      await expect(useCases.deleteDraft(mockUserId, mockSignatureId)).rejects.toThrow(
        "Tanda tangan final tidak dapat dihapus."
      );
      expect(mockContext.groupSignatureRepository.delete).not.toHaveBeenCalled();
    });
  });
});
