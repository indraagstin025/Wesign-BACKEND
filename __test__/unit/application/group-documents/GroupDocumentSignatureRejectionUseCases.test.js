import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupDocumentSignatureRejectionUseCases } from "../../../../src/application/group-documents/GroupDocumentSignatureRejectionUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";

describe("GroupDocumentSignatureRejectionUseCases", () => {
  let useCases;
  let mockContext;

  const mockGroupId = 10;
  const mockDocId = "doc-123";
  const mockAdminId = "user-admin-1";
  const mockMemberId = "user-member-2";

  beforeEach(() => {
    mockContext = {
      documentRepository: {
        findByIdSimple: jest.fn(),
        update: jest.fn().mockResolvedValue(),
      },
      groupMemberRepository: {
        findByGroupAndUser: jest.fn(),
      },
      groupDocumentSignerRepository: {
        findPendingByUserAndDoc: jest.fn(),
        updateStatusToRejected: jest.fn().mockResolvedValue(),
      },
      groupSignatureRepository: {
        deleteDrafts: jest.fn().mockResolvedValue(),
      },
      _emitToGroup: jest.fn(),
    };

    useCases = new GroupDocumentSignatureRejectionUseCases(mockContext);
  });

  describe("rejectDocument", () => {
    it("Happy Path: admin grup berhasil menolak dokumen yang berstatus pending", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId, status: "pending" };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(mockDoc);
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        userId: mockAdminId,
        groupId: mockGroupId,
        role: "admin_group",
      });
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({
        id: "signer-req-1",
        userId: mockAdminId,
        status: "PENDING",
      });

      // Act
      const result = await useCases.rejectDocument(
        mockAdminId,
        mockDocId,
        "Klausul pasal 3 tidak disetujui"
      );

      // Assert
      expect(mockContext.documentRepository.findByIdSimple).toHaveBeenCalledWith(mockDocId);
      expect(mockContext.groupMemberRepository.findByGroupAndUser).toHaveBeenCalledWith(
        mockGroupId,
        mockAdminId
      );
      expect(
        mockContext.groupDocumentSignerRepository.updateStatusToRejected
      ).toHaveBeenCalledWith(mockDocId, mockAdminId, "Klausul pasal 3 tidak disetujui");
      expect(mockContext.groupSignatureRepository.deleteDrafts).toHaveBeenCalledWith(
        mockDocId,
        mockAdminId
      );
      expect(mockContext.documentRepository.update).toHaveBeenCalledWith(mockDocId, {
        status: "draft",
      });
      expect(mockContext._emitToGroup).toHaveBeenCalledWith(
        mockGroupId,
        "group_document_update",
        expect.objectContaining({
          action: "signature_rejected",
          documentId: mockDocId,
          actorId: mockAdminId,
          reason: "Klausul pasal 3 tidak disetujui",
        })
      );
      expect(result).toEqual({
        message: "Dokumen ditolak. Proses tanda tangan dihentikan.",
        documentId: mockDocId,
        reason: "Klausul pasal 3 tidak disetujui",
      });
    });

    it("Negative Path: melempar NotFound jika dokumen tidak ada", async () => {
      // Arrange
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(null);

      // Act & Assert
      await expect(useCases.rejectDocument(mockAdminId, mockDocId)).rejects.toThrow(
        "Dokumen tidak ditemukan."
      );
    });

    it("Negative Path: melempar BadRequest jika dokumen bukan berstatus pending", async () => {
      // Arrange
      mockContext.documentRepository.findByIdSimple.mockResolvedValue({
        id: mockDocId,
        groupId: mockGroupId,
        status: "completed",
      });

      // Act & Assert
      await expect(useCases.rejectDocument(mockAdminId, mockDocId)).rejects.toThrow(
        "Dokumen tidak dalam status pending — tidak bisa ditolak."
      );
    });

    it("Negative Path: melempar BadRequest jika dokumen bukan dokumen grup", async () => {
      // Arrange
      mockContext.documentRepository.findByIdSimple.mockResolvedValue({
        id: mockDocId,
        groupId: null,
        status: "pending",
      });

      // Act & Assert
      await expect(useCases.rejectDocument(mockAdminId, mockDocId)).rejects.toThrow(
        "Dokumen ini bukan dokumen grup."
      );
    });

    it("Happy Path (Signer Rejection): Anggota biasa yang ditugaskan sebagai signer berhasil menolak tanda tangan", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId, status: "pending" };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({
        id: "signer-req-2",
        userId: mockMemberId,
        status: "PENDING",
      });
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        userId: mockMemberId,
        groupId: mockGroupId,
        role: "member", // Regular member but an assigned pending signer!
      });

      // Act
      const result = await useCases.rejectDocument(mockMemberId, mockDocId, "Tidak setuju pasal 2");

      // Assert
      expect(mockContext.groupDocumentSignerRepository.updateStatusToRejected).toHaveBeenCalledWith(
        mockDocId,
        mockMemberId,
        "Tidak setuju pasal 2"
      );
      expect(mockContext.groupSignatureRepository.deleteDrafts).toHaveBeenCalledWith(
        mockDocId,
        mockMemberId
      );
      expect(mockContext.documentRepository.update).toHaveBeenCalledWith(mockDocId, { status: "draft" });
      expect(result.reason).toBe("Tidak setuju pasal 2");
    });

    it("Security Check: User yang bukan penanda tangan dan bukan admin grup ditolak (Forbidden)", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId, status: "pending" };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        userId: "random-member",
        groupId: mockGroupId,
        role: "member", // Member but NOT an assigned signer
      });

      // Act & Assert
      await expect(useCases.rejectDocument("random-member", mockDocId)).rejects.toThrow(
        "Hanya penanda tangan yang ditugaskan atau admin grup yang dapat menolak dokumen."
      );
      expect(mockContext.documentRepository.update).not.toHaveBeenCalled();
    });

    it("Boundary Case: admin grup menolak dokumen saat admin bukan signer (adminSignerRequest null)", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, groupId: mockGroupId, status: "pending" };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(mockDoc);
      mockContext.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        userId: mockAdminId,
        groupId: mockGroupId,
        role: "admin_group",
      });
      // Admin is not a signer
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);

      // Act
      const result = await useCases.rejectDocument(mockAdminId, mockDocId);

      // Assert
      expect(mockContext.groupDocumentSignerRepository.updateStatusToRejected).not.toHaveBeenCalled();
      expect(mockContext.groupSignatureRepository.deleteDrafts).not.toHaveBeenCalled();
      expect(mockContext.documentRepository.update).toHaveBeenCalledWith(mockDocId, {
        status: "draft",
      });
      expect(result.documentId).toBe(mockDocId);
    });
  });
});
