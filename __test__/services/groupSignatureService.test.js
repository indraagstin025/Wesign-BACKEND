import { jest } from "@jest/globals";
import { GroupDocumentSignatureUseCases } from "../../src/application/group-documents/GroupDocumentSignatureUseCases.js";

describe("GroupDocumentSignatureUseCases", () => {
  let service;
  let mockGroupSignatureRepository;
  let mockGroupDocumentSignerRepository;
  let mockDocumentRepository;
  let mockVersionRepository;
  let mockGroupMemberRepository;
  let mockAuditService;
  let mockNotificationService;
  let mockIo;

  beforeEach(() => {
    mockGroupSignatureRepository = {
      findBySignerAndVersion: jest.fn(),
      findOwnershipById: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateConditional: jest.fn(),
      delete: jest.fn(),
      deleteDrafts: jest.fn(),
      signWithTransaction: jest.fn(),
    };

    mockGroupDocumentSignerRepository = {
      findPendingByUserAndDoc: jest.fn(),
      findByUserAndDoc: jest.fn(),
      updateSignatureId: jest.fn(),
      countPendingSigners: jest.fn(),
      updateStatusToRejected: jest.fn(),
    };

    mockDocumentRepository = {
      findByIdSimple: jest.fn(),
      update: jest.fn(),
    };

    mockVersionRepository = {
      findById: jest.fn(),
    };

    mockGroupMemberRepository = {
      findByGroupAndUser: jest.fn(),
      findAllAdminsByGroupId: jest.fn(),
    };

    mockAuditService = {
      log: jest.fn(),
    };

    mockNotificationService = {
      notifyAdminReadyToFinalize: jest.fn(),
    };

    mockIo = {
      to: jest.fn().mockReturnThis(),
      emit: jest.fn(),
    };

    service = new GroupDocumentSignatureUseCases({
      groupSignatureRepository: mockGroupSignatureRepository,
      groupDocumentSignerRepository: mockGroupDocumentSignerRepository,
      documentRepository: mockDocumentRepository,
      versionRepository: mockVersionRepository,
      groupMemberRepository: mockGroupMemberRepository,
      auditService: mockAuditService,
      io: mockIo,
      notificationService: mockNotificationService,
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ==========================================================================
  // saveDraft
  // ==========================================================================
  describe("saveDraft", () => {
    const userId = "user-123";
    const documentId = "doc-123";
    const signatureData = {
      method: "canvas",
      signatureImageUrl: "data:image/png;base64,abc",
      positionX: 100,
      positionY: 200,
      pageNumber: 1,
      width: 150,
      height: 75,
    };

    const mockDocument = {
      id: documentId,
      groupId: "group-1",
      currentVersionId: "version-123",
      status: "pending",
    };

    beforeEach(() => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue(mockDocument);
      mockGroupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({ id: "signer-1" });
    });

    it("Harus throw NotFound jika document tidak ditemukan", async () => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue(null);

      await expect(service.saveDraft(userId, documentId, signatureData)).rejects.toThrow("Dokumen tidak ditemukan.");
    });

    it("Harus throw BadRequest jika dokumen tidak punya versi aktif", async () => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue({ ...mockDocument, currentVersionId: null });

      await expect(service.saveDraft(userId, documentId, signatureData)).rejects.toThrow("Dokumen tidak memiliki versi aktif.");
    });

    it("Harus throw BadRequest jika dokumen bukan status pending", async () => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue({ ...mockDocument, status: "completed" });

      await expect(service.saveDraft(userId, documentId, signatureData)).rejects.toThrow("pending");
    });

    it("Harus throw Forbidden jika user bukan pending signer", async () => {
      mockGroupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);

      await expect(service.saveDraft(userId, documentId, signatureData)).rejects.toThrow("tidak terdaftar sebagai penanda tangan");
    });

    it("Harus CREATE draft baru jika belum ada existing draft", async () => {
      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);
      mockGroupSignatureRepository.create.mockResolvedValue({ id: "new-sig-1", status: "draft" });

      const result = await service.saveDraft(userId, documentId, signatureData);

      expect(mockGroupSignatureRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: String(userId),
          documentVersionId: "version-123",
          status: "draft",
        }),
      );
      expect(mockGroupDocumentSignerRepository.updateSignatureId).toHaveBeenCalledWith(documentId, String(userId), "new-sig-1");
      expect(result.id).toBe("new-sig-1");
    });

    it("Harus UPDATE draft jika sudah ada existing draft", async () => {
      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue({ id: "existing-sig-1" });
      mockGroupSignatureRepository.update.mockResolvedValue({ id: "existing-sig-1", status: "draft", positionX: 100 });

      const result = await service.saveDraft(userId, documentId, signatureData);

      expect(mockGroupSignatureRepository.update).toHaveBeenCalledWith(
        "existing-sig-1",
        expect.objectContaining({ status: "draft" }),
      );
      expect(result.id).toBe("existing-sig-1");
    });

    it("Harus gunakan default width/height 0 jika tidak ada", async () => {
      const dataWithoutSize = { ...signatureData };
      delete dataWithoutSize.width;
      delete dataWithoutSize.height;

      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);
      mockGroupSignatureRepository.create.mockResolvedValue({ id: "sig-1" });

      await service.saveDraft(userId, documentId, dataWithoutSize);

      expect(mockGroupSignatureRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ width: 0, height: 0 }),
      );
    });

    it("Harus gunakan default method canvas jika tidak ada", async () => {
      const dataWithoutMethod = { ...signatureData };
      delete dataWithoutMethod.method;

      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);
      mockGroupSignatureRepository.create.mockResolvedValue({ id: "sig-1" });

      await service.saveDraft(userId, documentId, dataWithoutMethod);

      expect(mockGroupSignatureRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ method: "canvas" }),
      );
    });

    it("Harus emit realtime event setelah save draft", async () => {
      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);
      mockGroupSignatureRepository.create.mockResolvedValue({ id: "sig-1" });

      await service.saveDraft(userId, documentId, signatureData);

      expect(mockIo.to).toHaveBeenCalledWith("group_group-1");
      expect(mockIo.emit).toHaveBeenCalledWith("group_document_update", expect.objectContaining({
        action: "draft_saved",
        documentId,
      }));
    });
  });

  // ==========================================================================
  // updateDraftPosition
  // ==========================================================================
  describe("updateDraftPosition", () => {
    const userId = "user-123";
    const signatureId = "sig-123";
    const positionData = {
      positionX: 200,
      positionY: 300,
      width: 180,
      height: 90,
      pageNumber: 2,
    };

    it("Harus berhasil update position dan return data", async () => {
      mockGroupSignatureRepository.updateConditional.mockResolvedValue({ count: 1 });

      const result = await service.updateDraftPosition(userId, signatureId, positionData);

      expect(mockGroupSignatureRepository.updateConditional).toHaveBeenCalledWith(
        expect.objectContaining({
          id: signatureId,
          signerId: String(userId),
          requireStatus: "draft",
        }),
      );
      expect(result.id).toBe(signatureId);
    });

    it("Harus throw NotFound jika signature tidak ditemukan (count 0)", async () => {
      mockGroupSignatureRepository.updateConditional.mockResolvedValue({ count: 0 });
      mockGroupSignatureRepository.findOwnershipById.mockResolvedValue(null);

      await expect(service.updateDraftPosition(userId, signatureId, positionData)).rejects.toThrow("Draft tanda tangan tidak ditemukan.");
    });

    it("Harus throw Forbidden jika bukan owner (count 0)", async () => {
      mockGroupSignatureRepository.updateConditional.mockResolvedValue({ count: 0 });
      mockGroupSignatureRepository.findOwnershipById.mockResolvedValue({ signerId: "other-user", status: "draft" });

      await expect(service.updateDraftPosition(userId, signatureId, positionData)).rejects.toThrow("tidak memiliki izin");
    });

    it("Harus throw BadRequest jika status final (count 0)", async () => {
      mockGroupSignatureRepository.updateConditional.mockResolvedValue({ count: 0 });
      mockGroupSignatureRepository.findOwnershipById.mockResolvedValue({ signerId: String(userId), status: "final" });

      await expect(service.updateDraftPosition(userId, signatureId, positionData)).rejects.toThrow("final tidak dapat diubah");
    });
  });

  // ==========================================================================
  // deleteDraft
  // ==========================================================================
  describe("deleteDraft", () => {
    const userId = "user-123";
    const signatureId = "sig-123";

    it("Harus return true jika berhasil delete", async () => {
      mockGroupSignatureRepository.findOwnershipById.mockResolvedValue({ signerId: String(userId), status: "draft" });
      mockGroupSignatureRepository.delete.mockResolvedValue({ count: 1 });

      const result = await service.deleteDraft(userId, signatureId);

      expect(result).toBe(true);
      expect(mockGroupSignatureRepository.delete).toHaveBeenCalledWith(signatureId);
    });

    it("Harus return false jika tidak ada yang dihapus", async () => {
      mockGroupSignatureRepository.findOwnershipById.mockResolvedValue({ signerId: String(userId), status: "draft" });
      mockGroupSignatureRepository.delete.mockResolvedValue({ count: 0 });

      const result = await service.deleteDraft(userId, signatureId);

      expect(result).toBe(false);
    });

    it("Harus throw NotFound jika signature tidak ditemukan", async () => {
      mockGroupSignatureRepository.findOwnershipById.mockResolvedValue(null);

      await expect(service.deleteDraft(userId, signatureId)).rejects.toThrow("Draft tanda tangan tidak ditemukan.");
    });

    it("Harus throw Forbidden jika bukan owner", async () => {
      mockGroupSignatureRepository.findOwnershipById.mockResolvedValue({ signerId: "other-user", status: "draft" });

      await expect(service.deleteDraft(userId, signatureId)).rejects.toThrow("tidak memiliki izin menghapus");
    });

    it("Harus throw BadRequest jika status final", async () => {
      mockGroupSignatureRepository.findOwnershipById.mockResolvedValue({ signerId: String(userId), status: "final" });

      await expect(service.deleteDraft(userId, signatureId)).rejects.toThrow("final tidak dapat dihapus");
    });
  });

  // ==========================================================================
  // signDocument
  // ==========================================================================
  describe("signDocument", () => {
    const userId = "user-123";
    const documentId = "doc-123";
    const signatureData = {
      signatureImageUrl: "data:image/png;base64,abc",
      positionX: 100,
      positionY: 200,
      pageNumber: 1,
      width: 150,
      height: 75,
    };
    const auditData = {
      ipAddress: "192.168.1.1",
      userAgent: "Mozilla/5.0",
    };
    const mockReq = { headers: {} };

    const mockDocument = {
      id: documentId,
      title: "Test Document",
      groupId: "group-1",
      currentVersionId: "version-123",
      status: "pending",
    };

    beforeEach(() => {
      mockGroupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({ id: "signer-request-1" });
      mockDocumentRepository.findByIdSimple.mockResolvedValue(mockDocument);
    });

    it("Harus throw Forbidden jika user bukan pending signer dan bukan retry", async () => {
      mockGroupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);
      mockGroupDocumentSignerRepository.findByUserAndDoc.mockResolvedValue(null);

      await expect(
        service.signDocument(userId, documentId, signatureData, auditData, mockReq),
      ).rejects.toThrow("tidak terdaftar sebagai penanda tangan");
    });

    it("Harus return alreadySigned response jika signer sudah SIGNED (retry idempotent)", async () => {
      mockGroupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);
      mockGroupDocumentSignerRepository.findByUserAndDoc.mockResolvedValue({
        status: "SIGNED",
        signatureGroup: { id: "final-sig", status: "final" },
      });
      mockGroupDocumentSignerRepository.countPendingSigners.mockResolvedValue(2);

      const result = await service.signDocument(userId, documentId, signatureData, auditData, mockReq);

      expect(result.alreadySigned).toBe(true);
      expect(result.remainingSigners).toBe(2);
    });

    it("Harus throw BadRequest jika dokumen tidak punya versi aktif", async () => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue({ ...mockDocument, currentVersionId: null });

      await expect(
        service.signDocument(userId, documentId, signatureData, auditData, mockReq),
      ).rejects.toThrow("tidak memiliki versi aktif");
    });

    it("Harus throw BadRequest jika dokumen bukan status pending", async () => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue({ ...mockDocument, status: "completed" });

      await expect(
        service.signDocument(userId, documentId, signatureData, auditData, mockReq),
      ).rejects.toThrow("tidak dalam status pending");
    });

    it("Harus berhasil sign dengan CREATE baru jika belum ada draft", async () => {
      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);
      mockGroupSignatureRepository.signWithTransaction.mockResolvedValue({
        finalSignature: { id: "new-sig-1", status: "final" },
        pendingCount: 2,
      });

      const result = await service.signDocument(userId, documentId, signatureData, auditData, mockReq);

      expect(mockGroupSignatureRepository.signWithTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId,
          userId: String(userId),
          existingSignatureId: null,
        }),
      );
      expect(result.isComplete).toBe(false);
      expect(result.readyToFinalize).toBe(false);
      expect(result.remainingSigners).toBe(2);
    });

    it("Harus berhasil sign dengan UPDATE jika sudah ada draft", async () => {
      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue({ id: "existing-draft" });
      mockGroupSignatureRepository.signWithTransaction.mockResolvedValue({
        finalSignature: { id: "existing-draft", status: "final" },
        pendingCount: 0,
      });
      mockGroupMemberRepository.findAllAdminsByGroupId.mockResolvedValue([]);

      const result = await service.signDocument(userId, documentId, signatureData, auditData, mockReq);

      expect(mockGroupSignatureRepository.signWithTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          existingSignatureId: "existing-draft",
        }),
      );
      expect(result.readyToFinalize).toBe(true);
      expect(result.remainingSigners).toBe(0);
    });

    it("Harus call auditService.log dengan parameter yang benar", async () => {
      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);
      mockGroupSignatureRepository.signWithTransaction.mockResolvedValue({
        finalSignature: { id: "sig-1" },
        pendingCount: 1,
      });

      await service.signDocument(userId, documentId, signatureData, auditData, mockReq);

      expect(mockAuditService.log).toHaveBeenCalledWith(
        "SIGN_DOCUMENT_GROUP",
        String(userId),
        documentId,
        expect.stringContaining("Test Document"),
        mockReq,
      );
    });

    it("Harus emit realtime event setelah sign", async () => {
      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);
      mockGroupSignatureRepository.signWithTransaction.mockResolvedValue({
        finalSignature: { id: "sig-1" },
        pendingCount: 1,
      });

      await service.signDocument(userId, documentId, signatureData, auditData, mockReq);

      expect(mockIo.to).toHaveBeenCalledWith("group_group-1");
      expect(mockIo.emit).toHaveBeenCalledWith("group_document_update", expect.objectContaining({
        action: "signature_added",
        documentId,
      }));
    });

    it("Harus notify admins jika semua signer selesai (pendingCount === 0)", async () => {
      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);
      mockGroupSignatureRepository.signWithTransaction.mockResolvedValue({
        finalSignature: { id: "sig-1" },
        pendingCount: 0,
      });
      mockGroupMemberRepository.findAllAdminsByGroupId.mockResolvedValue([
        { userId: "admin-1", group: { name: "Test Group" } },
      ]);

      await service.signDocument(userId, documentId, signatureData, auditData, mockReq);

      expect(mockNotificationService.notifyAdminReadyToFinalize).toHaveBeenCalledWith(
        "admin-1",
        "Test Document",
        "Test Group",
      );
    });

    it("Harus tidak notify admins jika masih ada signer pending", async () => {
      mockGroupSignatureRepository.findBySignerAndVersion.mockResolvedValue(null);
      mockGroupSignatureRepository.signWithTransaction.mockResolvedValue({
        finalSignature: { id: "sig-1" },
        pendingCount: 3,
      });

      await service.signDocument(userId, documentId, signatureData, auditData, mockReq);

      expect(mockNotificationService.notifyAdminReadyToFinalize).not.toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // rejectDocument
  // ==========================================================================
  describe("rejectDocument", () => {
    const userId = "admin-1";
    const documentId = "doc-123";

    const mockDocument = {
      id: documentId,
      groupId: "group-1",
      status: "pending",
    };

    beforeEach(() => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue(mockDocument);
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "admin_group" });
    });

    it("Harus throw NotFound jika document tidak ditemukan", async () => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue(null);

      await expect(service.rejectDocument(userId, documentId)).rejects.toThrow("Dokumen tidak ditemukan.");
    });

    it("Harus throw BadRequest jika dokumen bukan pending", async () => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue({ ...mockDocument, status: "completed" });

      await expect(service.rejectDocument(userId, documentId)).rejects.toThrow("tidak dalam status pending");
    });

    it("Harus throw BadRequest jika dokumen bukan dokumen grup", async () => {
      mockDocumentRepository.findByIdSimple.mockResolvedValue({ ...mockDocument, groupId: null });

      await expect(service.rejectDocument(userId, documentId)).rejects.toThrow("bukan dokumen grup");
    });

    it("Harus throw Forbidden jika bukan admin grup", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "member" });

      await expect(service.rejectDocument(userId, documentId)).rejects.toThrow("Hanya admin grup");
    });

    it("Harus throw Forbidden jika bukan member grup sama sekali", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      await expect(service.rejectDocument(userId, documentId)).rejects.toThrow("Hanya admin grup");
    });

    it("Harus berhasil reject dan bekukan dokumen", async () => {
      mockGroupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);

      const result = await service.rejectDocument(userId, documentId, "Alasan reject");

      expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { status: "draft" });
      expect(result.message).toContain("ditolak");
      expect(result.documentId).toBe(documentId);
      expect(result.reason).toBe("Alasan reject");
    });

    it("Harus update status signer jika admin juga pending signer", async () => {
      mockGroupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue({ id: "signer-1" });

      await service.rejectDocument(userId, documentId, "Reject reason");

      expect(mockGroupDocumentSignerRepository.updateStatusToRejected).toHaveBeenCalledWith(documentId, String(userId), "Reject reason");
      expect(mockGroupSignatureRepository.deleteDrafts).toHaveBeenCalledWith(documentId, String(userId));
    });

    it("Harus emit realtime event setelah reject", async () => {
      mockGroupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);

      await service.rejectDocument(userId, documentId);

      expect(mockIo.to).toHaveBeenCalledWith("group_group-1");
      expect(mockIo.emit).toHaveBeenCalledWith("group_document_update", expect.objectContaining({
        action: "signature_rejected",
        documentId,
      }));
    });
  });
});
