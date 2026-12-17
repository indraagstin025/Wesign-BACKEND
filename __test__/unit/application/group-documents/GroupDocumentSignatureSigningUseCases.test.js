import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupDocumentSignatureSigningUseCases } from "../../../../src/application/group-documents/GroupDocumentSignatureSigningUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";

describe("GroupDocumentSignatureSigningUseCases", () => {
  let useCases;
  let mockContext;

  const mockUserId = "user-signer-1";
  const mockDocId = "doc-123";
  const mockVersionId = "ver-456";
  const mockGroupId = 10;

  beforeEach(() => {
    mockContext = {
      _validateSignatureImageUrl: jest.fn(),
      _emitToGroup: jest.fn(),
      documentRepository: {
        findByIdSimple: jest.fn(),
      },
      groupDocumentSignerRepository: {
        findPendingByUserAndDoc: jest.fn(),
        findByUserAndDoc: jest.fn(),
        countPendingSigners: jest.fn(),
      },
      groupSignatureRepository: {
        findBySignerAndVersion: jest.fn(),
        signWithTransaction: jest.fn(),
      },
      groupMemberRepository: {
        findAllAdminsByGroupId: jest.fn().mockResolvedValue([]),
      },
      notificationService: {
        notifyAdminReadyToFinalize: jest.fn().mockResolvedValue(),
      },
      auditService: {
        log: jest.fn().mockResolvedValue(),
      },
    };

    useCases = new GroupDocumentSignatureSigningUseCases(mockContext);
  });

  describe("signDocument", () => {
    it("Happy Path: berhasil menandatangani dokumen grup dan mencatat audit trail serta consent", async () => {
      // Arrange
      const mockDoc = {
        id: mockDocId,
        title: "Perjanjian Kerjasama",
        currentVersionId: mockVersionId,
        status: "pending",
        groupId: mockGroupId,
      };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({
        id: "req-1",
        userId: mockUserId,
        status: "PENDING",
      });
      mockContext.groupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);

      const finalSignature = { id: "sig-signed-1", status: "SIGNED" };
      mockContext.groupSignatureRepository.signWithTransaction.mockResolvedValue({
        finalSignature,
        pendingCount: 1, // Masih ada 1 signer lain
      });

      const signatureData = {
        signatureImageUrl: "https://b2.storage/sign.png",
        positionX: 50,
        positionY: 80,
        pageNumber: 1,
      };
      const auditData = {
        ipAddress: "192.168.1.1",
        userAgent: "Mozilla/5.0",
      };

      // Act
      const result = await useCases.signDocument(mockUserId, mockDocId, signatureData, auditData);

      // Assert
      expect(mockContext._validateSignatureImageUrl).toHaveBeenCalledWith(signatureData.signatureImageUrl);
      expect(mockContext.groupSignatureRepository.signWithTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId: mockDocId,
          userId: mockUserId,
          payload: expect.objectContaining({
            status: "SIGNED",
            consentText:
              "Saya menyetujui dokumen ini secara elektronik dan mengikat secara hukum, serta menyatakan bahwa tanda tangan saya sah untuk dokumen grup ini.",
            ipAddress: "192.168.1.1",
            userAgent: "Mozilla/5.0",
          }),
        })
      );
      expect(mockContext.auditService.log).toHaveBeenCalledWith(
        "SIGN_DOCUMENT_GROUP",
        mockUserId,
        mockDocId,
        expect.stringContaining("Perjanjian Kerjasama"),
        null
      );
      expect(mockContext._emitToGroup).toHaveBeenCalledWith(
        mockGroupId,
        "group_document_update",
        expect.objectContaining({
          action: "signature_added",
          actorId: mockUserId,
          isReadyToFinalize: false,
          remainingSigners: 1,
        })
      );
      expect(result.readyToFinalize).toBe(false);
      expect(result.remainingSigners).toBe(1);
    });

    it("Happy Path: jika seluruh signer telah tanda tangan (pendingCount === 0), notifikasi admin untuk finalisasi", async () => {
      // Arrange
      const mockDoc = {
        id: mockDocId,
        title: "Perjanjian Selesai",
        currentVersionId: mockVersionId,
        status: "pending",
        groupId: mockGroupId,
      };
      mockContext.documentRepository.findByIdSimple.mockResolvedValue(mockDoc);
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({
        id: "req-1",
        userId: mockUserId,
      });

      mockContext.groupSignatureRepository.signWithTransaction.mockResolvedValue({
        finalSignature: { id: "sig-signed-last", status: "SIGNED" },
        pendingCount: 0, // All signed!
      });
      mockContext.groupMemberRepository.findAllAdminsByGroupId.mockResolvedValue([
        { userId: "admin-1", group: { name: "Grup A" } },
      ]);

      // Act
      const result = await useCases.signDocument(
        mockUserId,
        mockDocId,
        { signatureImageUrl: "https://b2.storage/sig.png" },
        { ipAddress: "127.0.0.1", userAgent: "test" }
      );

      // Assert
      expect(result.readyToFinalize).toBe(true);
      expect(result.remainingSigners).toBe(0);
      expect(mockContext.notificationService.notifyAdminReadyToFinalize).toHaveBeenCalledWith(
        "admin-1",
        "Perjanjian Selesai",
        "Grup A"
      );
    });

    it("Idempotent Path: mengembalikan respon 'alreadySigned' jika penanda tangan melakukan retry submit", async () => {
      // Arrange
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);
      mockContext.groupDocumentSignerRepository.findByUserAndDoc.mockResolvedValue({
        userId: mockUserId,
        status: "SIGNED",
        signatureGroup: { id: "sig-prev", status: "SIGNED" },
      });
      mockContext.groupDocumentSignerRepository.countPendingSigners.mockResolvedValue(0);

      // Act
      const result = await useCases.signDocument(
        mockUserId,
        mockDocId,
        { signatureImageUrl: "https://b2.storage/sig.png" },
        { ipAddress: "127.0.0.1", userAgent: "test" }
      );

      // Assert
      expect(result.alreadySigned).toBe(true);
      expect(mockContext.groupSignatureRepository.signWithTransaction).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar Forbidden jika user tidak terdaftar dalam permintaan tanda tangan", async () => {
      // Arrange
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);
      mockContext.groupDocumentSignerRepository.findByUserAndDoc.mockResolvedValue(null);

      // Act & Assert
      await expect(
        useCases.signDocument(
          mockUserId,
          mockDocId,
          { signatureImageUrl: "https://b2.storage/sig.png" },
          {}
        )
      ).rejects.toThrow("Anda tidak terdaftar sebagai penanda tangan");
    });

    it("Negative Path: melempar BadRequest jika dokumen bukan berstatus pending", async () => {
      // Arrange
      mockContext.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({
        id: "req-1",
      });
      mockContext.documentRepository.findByIdSimple.mockResolvedValue({
        id: mockDocId,
        currentVersionId: mockVersionId,
        status: "completed", // already completed
      });

      // Act & Assert
      await expect(
        useCases.signDocument(
          mockUserId,
          mockDocId,
          { signatureImageUrl: "https://b2.storage/sig.png" },
          {}
        )
      ).rejects.toThrow("Dokumen tidak dalam status pending — tidak bisa ditandatangani.");
    });
  });
});
