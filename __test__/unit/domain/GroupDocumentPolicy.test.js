import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { GroupDocumentPolicy } from "../../../src/domain/GroupDocumentPolicy.js";
import { DOCUMENT_STATUS } from "../../../src/config/constants.js";

describe("GroupDocumentPolicy Unit Tests", () => {
  let groupMemberRepository;
  let policy;

  const mockGroupId = 10;
  const mockUserId = "user-uploader-1";
  const mockAdminId = "user-admin-2";
  const mockMemberId = "user-member-3";

  beforeEach(() => {
    groupMemberRepository = {
      findByGroupAndUser: jest.fn(),
    };

    policy = new GroupDocumentPolicy({ groupMemberRepository });
  });

  describe("Constructor", () => {
    it("melempar InternalServerError jika groupMemberRepository tidak disediakan", () => {
      expect(() => new GroupDocumentPolicy({})).toThrow(
        "GroupDocumentPolicy membutuhkan groupMemberRepository."
      );
    });
  });

  describe("assertCanUploadGroupDocument", () => {
    it("Happy Path: berhasil jika user adalah anggota grup", async () => {
      // Arrange
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });

      // Act & Assert
      await expect(
        policy.assertCanUploadGroupDocument(mockGroupId, mockUserId)
      ).resolves.not.toThrow();

      expect(groupMemberRepository.findByGroupAndUser).toHaveBeenCalledWith(mockGroupId, mockUserId);
    });

    it("Negative Path: melempar Forbidden jika user bukan anggota grup", async () => {
      // Arrange
      groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      // Act & Assert
      await expect(
        policy.assertCanUploadGroupDocument(mockGroupId, "stranger")
      ).rejects.toThrow("Anda bukan anggota grup ini, sehingga tidak dapat mengunggah dokumen grup.");
    });

    it("Security (H-01): melempar Forbidden jika user berperan viewer", async () => {
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "viewer",
      });

      await expect(
        policy.assertCanUploadGroupDocument(mockGroupId, mockUserId)
      ).rejects.toThrow("Anggota dengan peran viewer tidak dapat mengunggah dokumen grup.");
    });
  });

  describe("assertCanAssignDocumentToGroup", () => {
    it("Happy Path: berhasil jika user adalah pemilik dokumen dan anggota grup tujuan", async () => {
      // Arrange
      const document = { id: "doc-1", userId: mockUserId };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });

      // Act & Assert
      await expect(
        policy.assertCanAssignDocumentToGroup(document, mockGroupId, mockUserId)
      ).resolves.not.toThrow();
    });

    it("Negative Path: melempar Forbidden jika user bukan pemilik dokumen", async () => {
      // Arrange
      const document = { id: "doc-1", userId: "owner-diff" };

      // Act & Assert
      await expect(
        policy.assertCanAssignDocumentToGroup(document, mockGroupId, mockUserId)
      ).rejects.toThrow("Hanya pemilik dokumen yang dapat memindahkan dokumen ke grup.");

      expect(groupMemberRepository.findByGroupAndUser).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar Forbidden jika pemilik dokumen bukan anggota grup tujuan", async () => {
      // Arrange
      const document = { id: "doc-1", userId: mockUserId };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      // Act & Assert
      await expect(
        policy.assertCanAssignDocumentToGroup(document, mockGroupId, mockUserId)
      ).rejects.toThrow("Anda bukan anggota grup ini, sehingga tidak dapat memindahkan dokumen ke grup.");
    });

    it("Security (H-01): melempar Forbidden jika pemilik dokumen berperan viewer di grup tujuan", async () => {
      const document = { id: "doc-1", userId: mockUserId };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "viewer",
      });

      await expect(
        policy.assertCanAssignDocumentToGroup(document, mockGroupId, mockUserId)
      ).rejects.toThrow("Anggota dengan peran viewer tidak dapat memindahkan dokumen ke grup.");
    });

    it("Security (K-02): menolak pemindahan dokumen yang masih terikat grup lain atau PackageItem", async () => {
      await expect(
        policy.assertCanAssignDocumentToGroup(
          { id: "doc-1", userId: mockUserId, groupId: 99 },
          mockGroupId,
          mockUserId
        )
      ).rejects.toThrow("Dokumen sudah tergabung dalam grup.");

      await expect(
        policy.assertCanAssignDocumentToGroup(
          { id: "doc-2", userId: mockUserId, type: "PackageItem" },
          mockGroupId,
          mockUserId
        )
      ).rejects.toThrow("Dokumen bagian dari paket tidak dapat dipindahkan ke grup.");
    });
  });

  describe("assertCanUnassignDocument", () => {
    it("Happy Path: berhasil jika user adalah pengunggah dokumen yang masih anggota aktif grup", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });

      // Act & Assert
      await expect(
        policy.assertCanUnassignDocument(document, mockUserId)
      ).resolves.not.toThrow();

      expect(groupMemberRepository.findByGroupAndUser).toHaveBeenCalledWith(mockGroupId, mockUserId);
    });

    it("Security (K-01): melempar Forbidden jika pengunggah sudah dikeluarkan dari grup", async () => {
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

      await expect(
        policy.assertCanUnassignDocument(document, mockUserId)
      ).rejects.toThrow("Hanya pengunggah atau admin grup yang dapat membatalkan penugasan grup.");
    });

    it("Happy Path: berhasil jika user adalah admin grup meskipun bukan pengunggah", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });

      // Act & Assert
      await expect(
        policy.assertCanUnassignDocument(document, mockAdminId)
      ).resolves.not.toThrow();

      expect(groupMemberRepository.findByGroupAndUser).toHaveBeenCalledWith(mockGroupId, mockAdminId);
    });

    it("Negative Path: melempar Forbidden jika user adalah anggota biasa dan bukan pengunggah", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockMemberId,
        role: "member",
      });

      // Act & Assert
      await expect(
        policy.assertCanUnassignDocument(document, mockMemberId)
      ).rejects.toThrow("Hanya pengunggah atau admin grup yang dapat membatalkan penugasan grup.");
    });

    it("Negative Path: melempar Forbidden jika dokumen tidak memiliki groupId", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: null, userId: mockUserId };

      // Act & Assert
      await expect(
        policy.assertCanUnassignDocument(document, mockUserId)
      ).rejects.toThrow("Hanya pengunggah atau admin grup yang dapat membatalkan penugasan grup.");
    });
  });

  describe("assertNoSignedSignersForUnassign", () => {
    it("Happy Path: berhasil jika belum ada penanda tangan yang berstatus SIGNED", () => {
      // Arrange
      const signers = [
        { userId: "u1", status: "PENDING" },
        { userId: "u2", status: "DRAFT" },
      ];

      // Act & Assert
      expect(() => policy.assertNoSignedSignersForUnassign(signers)).not.toThrow();
    });

    it("Negative Path: melempar BadRequest jika sudah ada penanda tangan yang SIGNED", () => {
      // Arrange
      const signers = [
        { userId: "u1", status: "SIGNED", user: { name: "Ahmad" } },
      ];

      // Act & Assert
      expect(() => policy.assertNoSignedSignersForUnassign(signers)).toThrow(
        "Dokumen tidak dapat dikeluarkan dari grup karena signer Ahmad sudah tanda tangan."
      );
    });
  });

  describe("assertCanUpdateSigners", () => {
    beforeEach(() => {
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });
    });

    it("Happy Path: berhasil jika uploader mengubah penanda tangan pada dokumen status draft/pending", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.PENDING };

      // Act & Assert
      await expect(
        policy.assertCanUpdateSigners(document, mockUserId)
      ).resolves.not.toThrow();
    });

    it("Negative Path: melempar Conflict jika status dokumen FINALIZING", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.FINALIZING };

      // Act & Assert
      await expect(
        policy.assertCanUpdateSigners(document, mockUserId)
      ).rejects.toThrow("Dokumen sedang dalam proses finalisasi dan tidak dapat mengubah daftar penanda tangan.");
    });

    it("Negative Path: melempar BadRequest jika status dokumen COMPLETED", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.COMPLETED };

      // Act & Assert
      await expect(
        policy.assertCanUpdateSigners(document, mockUserId)
      ).rejects.toThrow("Dokumen sudah selesai dan tidak dapat mengubah daftar penanda tangan.");
    });
  });

  describe("assertCanFinalize", () => {
    beforeEach(() => {
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });
    });

    it("Happy Path: berhasil jika admin grup memfinalisasi dokumen", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.PENDING };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });

      // Act & Assert
      await expect(
        policy.assertCanFinalize(document, mockAdminId)
      ).resolves.not.toThrow();
    });

    it("Negative Path: melempar Conflict jika dokumen sedang dalam proses finalisasi (FINALIZING)", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.FINALIZING };

      // Act & Assert
      await expect(
        policy.assertCanFinalize(document, mockUserId)
      ).rejects.toThrow("Dokumen sedang dalam proses finalisasi.");
    });

    it("Negative Path: melempar BadRequest jika dokumen sudah diarsipkan (ARCHIVED)", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.ARCHIVED };

      // Act & Assert
      await expect(
        policy.assertCanFinalize(document, mockUserId)
      ).rejects.toThrow("Dokumen yang sudah diarsipkan tidak dapat difinalisasi.");
    });
  });

  describe("assertCanDeleteDocument", () => {
    beforeEach(() => {
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });
    });

    it("Happy Path: berhasil jika pengunggah menghapus dokumen berstatus draft", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.DRAFT };

      // Act & Assert
      await expect(
        policy.assertCanDeleteDocument(document, mockUserId)
      ).resolves.not.toThrow();
    });

    it("Happy Path: berhasil jika admin grup menghapus dokumen grup", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.PENDING };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockAdminId,
        role: "admin_group",
      });

      // Act & Assert
      await expect(
        policy.assertCanDeleteDocument(document, mockAdminId)
      ).resolves.not.toThrow();
    });

    it("Negative Path: melempar Forbidden jika user bukan pengunggah dan bukan admin", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.DRAFT };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockMemberId,
        role: "member",
      });

      // Act & Assert
      await expect(
        policy.assertCanDeleteDocument(document, mockMemberId)
      ).rejects.toThrow("Hanya pengunggah atau admin grup yang dapat menghapus dokumen ini.");
    });

    it("Security Hardening: melempar Conflict jika dokumen sedang dalam status FINALIZING", async () => {
      // Arrange: Dokumen sedang diproses oleh background worker BullMQ
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId, status: DOCUMENT_STATUS.FINALIZING };

      // Act & Assert
      await expect(
        policy.assertCanDeleteDocument(document, mockUserId)
      ).rejects.toThrow("Dokumen sedang dalam proses finalisasi dan tidak dapat dihapus.");
    });
  });

  describe("assertCanRestoreDocument", () => {
    beforeEach(() => {
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockUserId,
        role: "member",
      });
    });

    it("Happy Path: berhasil jika pengunggah me-restore dokumen", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId };

      // Act & Assert
      await expect(
        policy.assertCanRestoreDocument(document, mockUserId)
      ).resolves.not.toThrow();
    });

    it("Negative Path: melempar Forbidden jika bukan pengunggah dan bukan admin", async () => {
      // Arrange
      const document = { id: "doc-1", groupId: mockGroupId, userId: mockUserId };
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({
        groupId: mockGroupId,
        userId: mockMemberId,
        role: "member",
      });

      // Act & Assert
      await expect(
        policy.assertCanRestoreDocument(document, mockMemberId)
      ).rejects.toThrow("Hanya pengunggah atau admin grup yang dapat me-restore dokumen ini.");
    });
  });
});
