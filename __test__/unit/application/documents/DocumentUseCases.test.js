import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { DocumentUseCases } from "../../../../src/application/documents/DocumentUseCases.js";
import DocumentError from "../../../../src/errors/DocumentError.js";

describe("DocumentUseCases (Facade)", () => {
  let facade;
  let mockDocRepo;
  let mockVersionRepo;
  let mockFileStorage;
  let mockAccessGuard;
  let mockStorageCleaner;
  let mockRealtimeEmitter;

  const mockUserId = "user-123";
  const mockDocId = "doc-456";

  beforeEach(() => {
    mockDocRepo = {
      findById: jest.fn(),
    };
    mockVersionRepo = {};
    mockFileStorage = {};
    mockAccessGuard = {
      verifyAccess: jest.fn(),
      verifyOwnership: jest.fn(),
    };
    mockStorageCleaner = {
      safeDelete: jest.fn(),
    };
    mockRealtimeEmitter = {
      emitToGroup: jest.fn(),
    };

    facade = new DocumentUseCases({
      documentRepository: mockDocRepo,
      versionRepository: mockVersionRepo,
      fileStorage: mockFileStorage,
      accessGuard: mockAccessGuard,
      storageCleaner: mockStorageCleaner,
      realtimeEmitter: mockRealtimeEmitter,
    });
  });

  describe("getDocumentById", () => {
    it("Happy Path: berhasil mengambil dokumen dan memverifikasi akses", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, userId: mockUserId, title: "Kontrak Kerja" };
      mockDocRepo.findById.mockResolvedValue(mockDoc);
      mockAccessGuard.verifyAccess.mockResolvedValue();

      // Act
      const result = await facade.getDocumentById(mockDocId, mockUserId);

      // Assert
      expect(mockDocRepo.findById).toHaveBeenCalledWith(mockDocId, mockUserId);
      expect(mockAccessGuard.verifyAccess).toHaveBeenCalledWith(mockDoc, mockUserId, undefined);
      expect(result).toEqual(mockDoc);
    });

    it("Negative Path: melempar NotFound jika dokumen tidak ada di repository", async () => {
      // Arrange
      mockDocRepo.findById.mockResolvedValue(null);

      // Act & Assert
      await expect(facade.getDocumentById(mockDocId, mockUserId)).rejects.toThrow(
        DocumentError
      );
      expect(mockAccessGuard.verifyAccess).not.toHaveBeenCalled();
    });

    it("Negative Path: melempar Forbidden jika accessGuard menolak akses", async () => {
      // Arrange
      const mockDoc = { id: mockDocId, userId: "other-user" };
      mockDocRepo.findById.mockResolvedValue(mockDoc);
      mockAccessGuard.verifyAccess.mockRejectedValue(
        DocumentError.Forbidden("Akses ditolak.")
      );

      // Act & Assert
      await expect(facade.getDocumentById(mockDocId, mockUserId)).rejects.toThrow(
        "Akses ditolak."
      );
    });
  });

  describe("Delegation to Sub-UseCases", () => {
    it("createDocument didelegasikan ke uploadUseCases.createDocument", async () => {
      // Arrange
      const spy = jest.spyOn(facade.uploadUseCases, "createDocument").mockResolvedValue({ id: "new-doc" });

      // Act
      const result = await facade.createDocument(mockUserId, {}, "Title", "General");

      // Assert
      expect(spy).toHaveBeenCalledWith(mockUserId, {}, "Title", "General");
      expect(result).toEqual({ id: "new-doc" });
    });

    it("getAllDocuments didelegasikan ke queryUseCases.getAllDocuments", async () => {
      // Arrange
      const spy = jest.spyOn(facade.queryUseCases, "getAllDocuments").mockResolvedValue({ data: [] });

      // Act
      const result = await facade.getAllDocuments(mockUserId, "search", 1, 10, "status");

      // Assert
      expect(spy).toHaveBeenCalledWith(mockUserId, "search", 1, 10, "status");
      expect(result).toEqual({ data: [] });
    });

    it("updateDocument didelegasikan ke metadataUseCases.updateDocument", async () => {
      // Arrange
      const spy = jest.spyOn(facade.metadataUseCases, "updateDocument").mockResolvedValue({ id: mockDocId, title: "New" });

      // Act
      const result = await facade.updateDocument(mockDocId, mockUserId, { title: "New" });

      // Assert
      expect(spy).toHaveBeenCalledWith(mockDocId, mockUserId, { title: "New" });
      expect(result).toEqual({ id: mockDocId, title: "New" });
    });

    it("deleteDocument didelegasikan ke trashUseCases.deleteDocument", async () => {
      // Arrange
      const spy = jest.spyOn(facade.trashUseCases, "deleteDocument").mockResolvedValue({ count: 1 });

      // Act
      const result = await facade.deleteDocument(mockDocId, mockUserId);

      // Assert
      expect(spy).toHaveBeenCalledWith(mockDocId, mockUserId, null);
      expect(result).toEqual({ count: 1 });
    });

    it("getDocumentFileUrl didelegasikan ke fileUrlUseCases.getDocumentFileUrl", async () => {
      // Arrange
      const spy = jest.spyOn(facade.fileUrlUseCases, "getDocumentFileUrl").mockResolvedValue("https://signed.url");

      // Act
      const result = await facade.getDocumentFileUrl(mockDocId, mockUserId, true);

      // Assert
      expect(spy).toHaveBeenCalledWith(mockDocId, mockUserId, true);
      expect(result).toBe("https://signed.url");
    });
  });

  describe("Internal Helper Functions", () => {
    it("_verifyOwnership memanggil accessGuard.verifyOwnership", () => {
      // Arrange
      const mockDoc = { id: mockDocId, userId: mockUserId };

      // Act
      facade._verifyOwnership(mockDoc, mockUserId, "Pesan error");

      // Assert
      expect(mockAccessGuard.verifyOwnership).toHaveBeenCalledWith(
        mockDoc,
        mockUserId,
        "Pesan error"
      );
    });

    it("_emitToGroup memanggil realtimeEmitter.emitToGroup", () => {
      // Act
      facade._emitToGroup(10, "doc_updated", { id: mockDocId });

      // Assert
      expect(mockRealtimeEmitter.emitToGroup).toHaveBeenCalledWith(
        10,
        "doc_updated",
        { id: mockDocId }
      );
    });
  });
});
