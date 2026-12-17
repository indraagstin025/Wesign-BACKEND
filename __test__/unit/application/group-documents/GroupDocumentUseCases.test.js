import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupDocumentUseCases } from "../../../../src/application/group-documents/GroupDocumentUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";

describe("GroupDocumentUseCases (Root Facade)", () => {
  let facade;
  let mockDeps;

  const mockGroupId = 10;

  beforeEach(() => {
    mockDeps = {
      documentRepository: {},
      versionRepository: {},
      groupMemberRepository: {
        findManyByGroupAndUserIds: jest.fn(),
      },
      groupDocumentSignerRepository: {},
      groupSignatureRepository: {},
      fileStorage: {},
      userService: {},
      pdfService: {},
      notificationService: {
        notifySigners: jest.fn().mockResolvedValue(),
      },
      io: {},
      accessGuard: {
        verifyAccess: jest.fn().mockResolvedValue(),
      },
      realtimeEmitter: {
        emitToGroup: jest.fn(),
      },
      storageCleaner: {
        safeDelete: jest.fn().mockResolvedValue(),
      },
    };

    facade = new GroupDocumentUseCases(mockDeps);
  });

  describe("Delegation to Sub-UseCases", () => {
    it("mendelegasikan createGroupDocument ke lifecycleUseCases", async () => {
      const spy = jest.spyOn(facade.lifecycleUseCases, "createGroupDocument").mockResolvedValue({ id: "doc-1" });
      const result = await facade.createGroupDocument("u1", 10, {}, "Title");
      expect(spy).toHaveBeenCalledWith("u1", 10, {}, "Title", []);
      expect(result).toEqual({ id: "doc-1" });
    });

    it("mendelegasikan updateGroupDocumentSigners ke signerUseCases", async () => {
      const spy = jest.spyOn(facade.signerUseCases, "updateGroupDocumentSigners").mockResolvedValue({ id: "doc-1" });
      const result = await facade.updateGroupDocumentSigners(10, "doc-1", "u1", ["u2"]);
      expect(spy).toHaveBeenCalledWith(10, "doc-1", "u1", ["u2"]);
      expect(result).toEqual({ id: "doc-1" });
    });

    it("mendelegasikan finalizeGroupDocument ke finalizationUseCases", async () => {
      const spy = jest.spyOn(facade.finalizationUseCases, "finalizeGroupDocument").mockResolvedValue({ jobId: "job-1" });
      const result = await facade.finalizeGroupDocument(10, "doc-1", "u1", {});
      expect(spy).toHaveBeenCalledWith(10, "doc-1", "u1", {});
      expect(result).toEqual({ jobId: "job-1" });
    });

    it("mendelegasikan signDocument ke signatureUseCases", async () => {
      const spy = jest.spyOn(facade.signatureUseCases, "signDocument").mockResolvedValue({ status: "SIGNED" });
      const result = await facade.signDocument("u1", "doc-1", {}, {});
      expect(spy).toHaveBeenCalledWith("u1", "doc-1", {}, {}, null);
      expect(result).toEqual({ status: "SIGNED" });
    });
  });

  describe("_validateSignerMembership", () => {
    it("Happy Path: berhasil jika seluruh signer adalah anggota grup", async () => {
      // Arrange
      mockDeps.groupMemberRepository.findManyByGroupAndUserIds.mockResolvedValue([
        { userId: "u1" },
        { userId: "u2" },
      ]);

      // Act & Assert (should not throw)
      await expect(
        facade._validateSignerMembership(mockGroupId, ["u1", "u2"])
      ).resolves.not.toThrow();
    });

    it("Negative Path: melempar BadRequest jika terdapat signer yang bukan anggota grup", async () => {
      // Arrange (hanya u1 yang ditemukan sebagai member)
      mockDeps.groupMemberRepository.findManyByGroupAndUserIds.mockResolvedValue([
        { userId: "u1" },
      ]);

      // Act & Assert
      await expect(
        facade._validateSignerMembership(mockGroupId, ["u1", "u-intruder"])
      ).rejects.toThrow("Penanda tangan berikut bukan anggota grup ini: u-intruder");
    });

    it("Boundary Case: mengembalikan tanpa query DB jika signerUserIds kosong", async () => {
      // Act
      await facade._validateSignerMembership(mockGroupId, []);

      // Assert
      expect(mockDeps.groupMemberRepository.findManyByGroupAndUserIds).not.toHaveBeenCalled();
    });
  });

  describe("Internal helpers", () => {
    it("_emitToGroup memanggil realtimeEmitter.emitToGroup", () => {
      facade._emitToGroup(mockGroupId, "test_event", { data: 1 });
      expect(mockDeps.realtimeEmitter.emitToGroup).toHaveBeenCalledWith(mockGroupId, "test_event", { data: 1 });
    });

    it("_notifySignersBestEffort memanggil notificationService", async () => {
      await facade._notifySignersBestEffort(["u1"], "Judul", "Tim Legal");
      expect(mockDeps.notificationService.notifySigners).toHaveBeenCalledWith(["u1"], "Judul", "Tim Legal");
    });
  });
});
