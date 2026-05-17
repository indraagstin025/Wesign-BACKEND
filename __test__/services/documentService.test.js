/**
 * Unit Tests for DocumentService — fokus pada Quick Wins #41, #46, #47, #48, #50, #51.
 */

import { jest } from "@jest/globals";

// Mock pdfjs-dist + pdfValidator (chain via DocumentAccessGuard) sebelum import.
jest.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({}), { virtual: true });
jest.mock("../../src/utils/pdfValidator.js", () => ({
  isPdfEncrypted: jest.fn().mockResolvedValue(false),
  isPdfImageOnly: jest.fn().mockResolvedValue(false),
}));

import { DocumentService } from "../../src/services/documentService.js";
import CommonError from "../../src/errors/CommonError.js";
import DocumentError from "../../src/errors/DocumentError.js";
import {
  DOCUMENT_TYPES,
  SIGNED_URL_TTL_SECONDS,
} from "../../src/config/constants.js";

describe("DocumentService — Quick Wins", () => {
  let service;
  let mockDocumentRepository;
  let mockVersionRepository;
  let mockSignatureRepository;
  let mockFileStorage;
  let mockUserService;
  let mockGroupMemberRepository;
  let mockAuditService;

  const userId = "user-1";
  const documentId = "doc-1";

  beforeEach(() => {
    mockDocumentRepository = {
      findById: jest.fn(),
      findByIdSimple: jest.fn(),
      findPersonalByTitle: jest.fn(),
      findAllByUserId: jest.fn(),
      update: jest.fn().mockImplementation((id, data) => Promise.resolve({ id, ...data })),
      deleteById: jest.fn(),
      createWithFirstVersion: jest.fn(),
    };

    mockVersionRepository = {
      findById: jest.fn(),
      findAllByDocumentId: jest.fn(),
      findHistoryByDocumentId: jest.fn(),
      findMetadataById: jest.fn(),
      findRollbackCandidatesByDocumentId: jest.fn(),
      findStorageUrlsByDocumentId: jest.fn(),
      findByUserAndHash: jest.fn(),
      countByDocumentId: jest.fn(),
      deleteById: jest.fn().mockResolvedValue({}),
      deleteManyByIds: jest.fn().mockResolvedValue({ count: 0 }),
    };

    mockSignatureRepository = {
      deleteBySignerAndVersion: jest.fn().mockResolvedValue({ count: 0 }),
    };

    mockFileStorage = {
      uploadDocument: jest.fn(),
      deleteFile: jest.fn().mockResolvedValue(undefined),
      getSignedUrl: jest.fn().mockResolvedValue("https://signed.example/url"),
    };

    mockUserService = {};
    mockGroupMemberRepository = { findByGroupAndUser: jest.fn() };
    mockAuditService = { log: jest.fn().mockResolvedValue(undefined) };

    service = new DocumentService({
      documentRepository: mockDocumentRepository,
      versionRepository: mockVersionRepository,
      signatureRepository: mockSignatureRepository,
      fileStorage: mockFileStorage,
      userService: mockUserService,
      groupMemberRepository: mockGroupMemberRepository,
      auditService: mockAuditService,
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // -----------------------------------------------------------------
  // FIX #48 — error type yang benar
  // -----------------------------------------------------------------
  describe("[FIX #48] error type semantik", () => {
    it("getAllDocuments throw CommonError.BadRequest bila userId kosong", async () => {
      await expect(service.getAllDocuments(null)).rejects.toBeInstanceOf(CommonError);
      await expect(service.getAllDocuments(null)).rejects.toMatchObject({ statusCode: 400 });
    });

    it("getDocumentFileUrl throw CommonError.BadRequest bila tidak ada currentVersion", async () => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId,
        currentVersionId: null,
        currentVersion: null,
      });

      await expect(service.getDocumentFileUrl(documentId, userId)).rejects.toBeInstanceOf(CommonError);
      await expect(service.getDocumentFileUrl(documentId, userId)).rejects.toMatchObject({ statusCode: 400 });
    });

    it("getDocumentFilePath throw CommonError.BadRequest bila tidak ada currentVersionId", async () => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId,
        currentVersionId: null,
      });

      await expect(service.getDocumentFilePath(documentId, userId)).rejects.toBeInstanceOf(CommonError);
      await expect(service.getDocumentFilePath(documentId, userId)).rejects.toMatchObject({ statusCode: 400 });
    });

    it("getDocumentFilePath throw DocumentError.InvalidVersion bila version record hilang", async () => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId,
        currentVersionId: "v-missing",
      });
      // [FIX #40] Service skrg pakai findByIdSimple (light variant)
      mockVersionRepository.findMetadataById.mockResolvedValue(null);

      await expect(service.getDocumentFilePath(documentId, userId)).rejects.toBeInstanceOf(DocumentError);
    });
  });

  // -----------------------------------------------------------------
  // FIX #46 — whitelist `type` di updateDocument
  // -----------------------------------------------------------------
  describe("[FIX #46] updateDocument whitelist type", () => {
    beforeEach(() => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId,
        title: "Doc",
        type: DOCUMENT_TYPES.GENERAL,
      });
    });

    it("Throw BadRequest bila user mencoba set type 'PackageItem'", async () => {
      await expect(
        service.updateDocument(documentId, userId, { type: DOCUMENT_TYPES.PACKAGE_ITEM })
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(mockDocumentRepository.update).not.toHaveBeenCalled();
    });

    it("Throw BadRequest bila type tidak dikenali", async () => {
      await expect(
        service.updateDocument(documentId, userId, { type: "Random" })
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(mockDocumentRepository.update).not.toHaveBeenCalled();
    });

    it("Memanggil update bila type valid (General)", async () => {
      await service.updateDocument(documentId, userId, { type: DOCUMENT_TYPES.GENERAL });
      expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { type: DOCUMENT_TYPES.GENERAL });
    });

    it("Memanggil update bila type valid (Invoice)", async () => {
      await service.updateDocument(documentId, userId, { type: DOCUMENT_TYPES.INVOICE });
      expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { type: DOCUMENT_TYPES.INVOICE });
    });

    it("Throw BadRequest bila type 'Group' (bukan user-selectable)", async () => {
      await expect(
        service.updateDocument(documentId, userId, { type: DOCUMENT_TYPES.GROUP })
      ).rejects.toThrow(/tidak diizinkan/);
    });

    it("Memanggil update bila type valid (Contract)", async () => {
      await service.updateDocument(documentId, userId, { type: DOCUMENT_TYPES.CONTRACT });
      expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { type: DOCUMENT_TYPES.CONTRACT });
    });

    it("Memanggil update bila type valid (Invoice)", async () => {
      await service.updateDocument(documentId, userId, { type: DOCUMENT_TYPES.INVOICE });
      expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { type: DOCUMENT_TYPES.INVOICE });
    });

    it("Memanggil update bila type valid (Certificate)", async () => {
      await service.updateDocument(documentId, userId, { type: DOCUMENT_TYPES.CERTIFICATE });
      expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { type: DOCUMENT_TYPES.CERTIFICATE });
    });
  });

  // -----------------------------------------------------------------
  // FIX #47 — deleteVersion: aturan terakhir/aktif disatukan di service
  // -----------------------------------------------------------------
  describe("[FIX #47] deleteVersion aturan terkonsolidasi", () => {
    const versionId = "v-2";

    beforeEach(() => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId,
        currentVersionId: "v-1",
      });
      // [FIX #40] Service deleteVersion skrg pakai findByIdSimple
      mockVersionRepository.findMetadataById.mockResolvedValue({
        id: versionId,
        documentId,
        url: "path/to/v2.pdf",
      });
    });

    it("Throw DocumentError.DeleteActiveVersionFailed bila versi sedang aktif", async () => {
      mockDocumentRepository.findById.mockResolvedValueOnce({
        id: documentId,
        userId,
        currentVersionId: versionId,
      });

      await expect(service.deleteVersion(documentId, versionId, userId)).rejects.toBeInstanceOf(DocumentError);
      expect(mockVersionRepository.deleteById).not.toHaveBeenCalled();
    });

    it("Throw BadRequest bila menghapus versi terakhir (count <= 1)", async () => {
      mockVersionRepository.countByDocumentId.mockResolvedValue(1);

      await expect(service.deleteVersion(documentId, versionId, userId)).rejects.toBeInstanceOf(CommonError);
      expect(mockVersionRepository.deleteById).not.toHaveBeenCalled();
    });

    it("Berhasil hapus bila bukan versi aktif & count > 1", async () => {
      mockVersionRepository.countByDocumentId.mockResolvedValue(2);

      const result = await service.deleteVersion(documentId, versionId, userId);

      expect(mockFileStorage.deleteFile).toHaveBeenCalledWith("path/to/v2.pdf");
      expect(mockVersionRepository.deleteById).toHaveBeenCalledWith(versionId);
      expect(result).toEqual({ message: "Versi dokumen berhasil dihapus." });
      // [FIX #40] deleteVersion sengaja TIDAK pakai bulk (hanya 1 versi)
      expect(mockVersionRepository.deleteManyByIds).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------
  // FIX #43 — createDocument race + transactional dedup
  // -----------------------------------------------------------------
  describe("[FIX #43] createDocument race-safe transaction", () => {
    let serviceWithFastPath;
    const file = { originalname: "k.pdf", buffer: Buffer.from("fake"), mimetype: "application/pdf" };

    beforeEach(() => {
      // Patch _processDocumentUpload supaya test tidak menyentuh real validator.
      serviceWithFastPath = service;
      jest
        .spyOn(serviceWithFastPath, "_processDocumentUpload")
        .mockResolvedValue({ hash: "h-1", filePath: "user/doc.pdf" });
    });

    it("Cleanup storage saat fast-path dedup hash menemukan duplikat", async () => {
      mockVersionRepository.findByUserAndHash.mockResolvedValue({ id: "old-v" });

      await expect(serviceWithFastPath.createDocument(userId, file, "Kontrak"))
        .rejects.toBeInstanceOf(Error);

      expect(mockFileStorage.deleteFile).toHaveBeenCalledWith("user/doc.pdf");
      expect(mockDocumentRepository.createWithFirstVersion).not.toHaveBeenCalled();
    });

    it("Cleanup storage saat fast-path dedup judul menemukan duplikat", async () => {
      mockVersionRepository.findByUserAndHash.mockResolvedValue(null);
      mockDocumentRepository.findPersonalByTitle.mockResolvedValue({ id: "old-doc" });

      await expect(serviceWithFastPath.createDocument(userId, file, "Kontrak"))
        .rejects.toBeInstanceOf(Error);

      expect(mockFileStorage.deleteFile).toHaveBeenCalledWith("user/doc.pdf");
      expect(mockDocumentRepository.createWithFirstVersion).not.toHaveBeenCalled();
    });

    it("Cleanup storage saat transaction throw (race window — pre-check lolos tapi transactional cek menolak)", async () => {
      mockVersionRepository.findByUserAndHash.mockResolvedValue(null);
      mockDocumentRepository.findPersonalByTitle.mockResolvedValue(null);
      // Simulasikan transaction throw karena race-loser detect duplikat
      mockDocumentRepository.createWithFirstVersion.mockRejectedValue(new Error("dup"));

      await expect(serviceWithFastPath.createDocument(userId, file, "Kontrak"))
        .rejects.toThrow("dup");

      expect(mockFileStorage.deleteFile).toHaveBeenCalledWith("user/doc.pdf");
    });

    it("Storage cleanup error tidak menutupi error asli (tetap rethrow error transaksi)", async () => {
      mockVersionRepository.findByUserAndHash.mockResolvedValue(null);
      mockDocumentRepository.findPersonalByTitle.mockResolvedValue(null);
      mockDocumentRepository.createWithFirstVersion.mockRejectedValue(new Error("transaction failed"));
      mockFileStorage.deleteFile.mockRejectedValue(new Error("S3 down"));

      await expect(serviceWithFastPath.createDocument(userId, file, "Kontrak"))
        .rejects.toThrow("transaction failed");
    });

    it("Happy path: pre-check lolos, transaction sukses → tidak panggil cleanup", async () => {
      mockVersionRepository.findByUserAndHash.mockResolvedValue(null);
      mockDocumentRepository.findPersonalByTitle.mockResolvedValue(null);
      mockDocumentRepository.createWithFirstVersion.mockResolvedValue({
        id: "doc-new",
        userId,
        title: "Kontrak",
        currentVersionId: "v-new",
      });

      const result = await serviceWithFastPath.createDocument(userId, file, "Kontrak");

      expect(result.id).toBe("doc-new");
      expect(mockFileStorage.deleteFile).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------
  // FIX #41 — useOldVersion order rollback
  // -----------------------------------------------------------------
  describe("[FIX #41] useOldVersion order rollback", () => {
    const v1 = { id: "v-1", url: "v1.pdf", createdAt: new Date("2026-01-01") };
    const v2 = { id: "v-2", url: "v2.pdf", createdAt: new Date("2026-02-01") };
    const v3 = { id: "v-3", url: "v3.pdf", createdAt: new Date("2026-03-01") };

    beforeEach(() => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId,
        currentVersionId: v3.id,
      });
      // [FIX #40] Service skrg pakai findAllIdsByDocumentId (light variant, ASC).
      // Mock berperilaku sama — sorted ASC dari repo.
      mockVersionRepository.findRollbackCandidatesByDocumentId.mockResolvedValue([v1, v2, v3]);
    });

    it("Throw BadRequest bila versionId bukan V1", async () => {
      await expect(service.useOldVersion(documentId, v2.id, userId)).rejects.toBeInstanceOf(CommonError);
      expect(mockDocumentRepository.update).not.toHaveBeenCalled();
    });

    it("Reset currentVersionId ke V1 SEBELUM hapus V2..N (order benar)", async () => {
      const callOrder = [];
      mockDocumentRepository.update.mockImplementation((id, data) => {
        callOrder.push(`update:${id}:${data.currentVersionId}`);
        return Promise.resolve({ id, ...data });
      });
      mockVersionRepository.deleteManyByIds.mockImplementation((ids) => {
        callOrder.push(`deleteManyByIds:${ids.join(",")}`);
        return Promise.resolve({ count: ids.length });
      });
      mockFileStorage.deleteFile.mockImplementation((url) => {
        callOrder.push(`deleteFile:${url}`);
        return Promise.resolve();
      });

      await service.useOldVersion(documentId, v1.id, userId);

      // Update DB harus terjadi PERTAMA, sebelum deleteFile/deleteManyByIds
      expect(callOrder[0]).toBe(`update:${documentId}:${v1.id}`);
      // [FIX #37] DB delete sekali via bulk, BUKAN N kali via deleteById
      expect(callOrder).toContain(`deleteManyByIds:${v2.id},${v3.id}`);
      expect(mockVersionRepository.deleteById).not.toHaveBeenCalled();
    });

    it("File deletion error tidak menggagalkan rollback (best-effort)", async () => {
      mockFileStorage.deleteFile.mockRejectedValueOnce(new Error("S3 down"));

      await expect(service.useOldVersion(documentId, v1.id, userId)).resolves.toBeDefined();
      // [FIX #37] satu bulk call, dengan ID v2 dan v3
      expect(mockVersionRepository.deleteManyByIds).toHaveBeenCalledWith([v2.id, v3.id]);
    });
  });

  // -----------------------------------------------------------------
  // FIX #49 — useOldVersion cleanup signatures + audit log
  // -----------------------------------------------------------------
  describe("[FIX #49] useOldVersion cleanup signatures + audit", () => {
    const v1 = { id: "v-1", url: "v1.pdf", createdAt: new Date("2026-01-01") };
    const v2 = { id: "v-2", url: "v2.pdf", createdAt: new Date("2026-02-01") };
    const v3 = { id: "v-3", url: "v3.pdf", createdAt: new Date("2026-03-01") };

    beforeEach(() => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId,
        title: "Kontrak A",
        currentVersionId: v3.id,
      });
      // [FIX #40] Service skrg pakai findAllIdsByDocumentId (light variant, ASC).
      mockVersionRepository.findRollbackCandidatesByDocumentId.mockResolvedValue([v1, v2, v3]);
    });

    it("Memanggil signatureRepository.deleteBySignerAndVersion(null, versionId) untuk setiap versi yang dihapus", async () => {
      await service.useOldVersion(documentId, v1.id, userId);

      expect(mockSignatureRepository.deleteBySignerAndVersion).toHaveBeenCalledTimes(2);
      expect(mockSignatureRepository.deleteBySignerAndVersion).toHaveBeenCalledWith(null, v2.id);
      expect(mockSignatureRepository.deleteBySignerAndVersion).toHaveBeenCalledWith(null, v3.id);
    });

    it("Cleanup signature error tidak menggagalkan rollback (best-effort)", async () => {
      mockSignatureRepository.deleteBySignerAndVersion.mockRejectedValueOnce(new Error("DB blip"));

      await expect(service.useOldVersion(documentId, v1.id, userId)).resolves.toBeDefined();
      // [FIX #37] Versi tetap dihapus via bulk walau cleanup signature gagal
      expect(mockVersionRepository.deleteManyByIds).toHaveBeenCalledWith([v2.id, v3.id]);
    });

    it("Emit auditService.log('ROLLBACK_DOCUMENT_VERSION', ...) dengan req", async () => {
      const fakeReq = { headers: { "x-forwarded-for": "1.2.3.4" } };

      await service.useOldVersion(documentId, v1.id, userId, fakeReq);

      expect(mockAuditService.log).toHaveBeenCalledTimes(1);
      const callArgs = mockAuditService.log.mock.calls[0];
      expect(callArgs[0]).toBe("ROLLBACK_DOCUMENT_VERSION");
      expect(callArgs[1]).toBe(userId);
      expect(callArgs[2]).toBe(documentId);
      expect(callArgs[3]).toMatch(/Kontrak A/);
      expect(callArgs[3]).toMatch(/2 versi/);
      expect(callArgs[4]).toBe(fakeReq);
    });

    it("Audit log error tidak membatalkan rollback yang sudah sukses", async () => {
      mockAuditService.log.mockRejectedValueOnce(new Error("audit DB down"));

      const result = await service.useOldVersion(documentId, v1.id, userId);

      expect(result).toBeDefined();
      // currentVersionId tetap di-update dan versi tetap di-cleanup via bulk
      expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, expect.objectContaining({
        currentVersionId: v1.id,
      }));
      // [FIX #37] satu bulk call alih-alih N deleteById
      expect(mockVersionRepository.deleteManyByIds).toHaveBeenCalledWith([v2.id, v3.id]);
    });

    it("Tidak crash bila auditService null", async () => {
      const serviceNoAudit = new DocumentService({
        documentRepository: mockDocumentRepository,
        versionRepository: mockVersionRepository,
        signatureRepository: mockSignatureRepository,
        fileStorage: mockFileStorage,
        userService: mockUserService,
        groupMemberRepository: mockGroupMemberRepository,
        auditService: null,
      });

      await expect(serviceNoAudit.useOldVersion(documentId, v1.id, userId)).resolves.toBeDefined();
    });

    it("Tidak crash bila signatureRepository tanpa method deleteBySignerAndVersion", async () => {
      const serviceNoSigRepo = new DocumentService({
        documentRepository: mockDocumentRepository,
        versionRepository: mockVersionRepository,
        signatureRepository: {},
        fileStorage: mockFileStorage,
        userService: mockUserService,
        groupMemberRepository: mockGroupMemberRepository,
        auditService: mockAuditService,
      });

      await expect(serviceNoSigRepo.useOldVersion(documentId, v1.id, userId)).resolves.toBeDefined();
    });
  });

  // -----------------------------------------------------------------
  // FIX #50 — getDocumentHistory versionNumber eksplisit
  // -----------------------------------------------------------------
  describe("[FIX #50] getDocumentHistory versionNumber stabil", () => {
    it("Numbering berdasarkan createdAt asc, tidak bergantung urutan repo", async () => {
      const v1 = { id: "v-1", createdAt: new Date("2026-01-01") };
      const v2 = { id: "v-2", createdAt: new Date("2026-02-01") };
      const v3 = { id: "v-3", createdAt: new Date("2026-03-01") };

      mockDocumentRepository.findById.mockResolvedValue({ id: documentId, userId });
      // Repo balikkan urutan acak — service tetap harus number stabil
      mockVersionRepository.findHistoryByDocumentId.mockResolvedValue([v2, v3, v1]);

      const history = await service.getDocumentHistory(documentId, userId);
      const byId = Object.fromEntries(history.map((h) => [h.id, h.versionNumber]));

      expect(byId["v-1"]).toBe(1);
      expect(byId["v-2"]).toBe(2);
      expect(byId["v-3"]).toBe(3);
    });

    it("Mempertahankan urutan output sesuai repository (tidak ikut sort asc)", async () => {
      const v1 = { id: "v-1", createdAt: new Date("2026-01-01") };
      const v2 = { id: "v-2", createdAt: new Date("2026-02-01") };

      mockDocumentRepository.findById.mockResolvedValue({ id: documentId, userId });
      mockVersionRepository.findHistoryByDocumentId.mockResolvedValue([v2, v1]); // desc

      const history = await service.getDocumentHistory(documentId, userId);
      expect(history.map((h) => h.id)).toEqual(["v-2", "v-1"]);
      expect(history[0].versionNumber).toBe(2);
      expect(history[1].versionNumber).toBe(1);
    });
  });

  // -----------------------------------------------------------------
  // FIX #51 — TTL signed URL via konstanta
  // -----------------------------------------------------------------
  describe("[FIX #51] signed URL TTL via konstanta", () => {
    it("getDocumentFileUrl pakai SIGNED_URL_TTL_SECONDS", async () => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId,
        currentVersionId: "v-1",
        currentVersion: { url: "path/v1.pdf" },
      });

      await service.getDocumentFileUrl(documentId, userId);

      expect(mockFileStorage.getSignedUrl).toHaveBeenCalledWith(
        "path/v1.pdf",
        SIGNED_URL_TTL_SECONDS,
        null
      );
    });

    it("getVersionFileUrl pakai SIGNED_URL_TTL_SECONDS", async () => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId,
        title: "Kontrak",
      });
      // [FIX #40] Service skrg pakai findByIdSimple
      mockVersionRepository.findMetadataById.mockResolvedValue({
        id: "v-1",
        documentId,
        url: "path/v1.pdf",
        versionNumber: 1,
      });

      await service.getVersionFileUrl(documentId, "v-1", userId);

      expect(mockFileStorage.getSignedUrl).toHaveBeenCalledWith(
        "path/v1.pdf",
        SIGNED_URL_TTL_SECONDS,
        null
      );
    });
  });

  // -----------------------------------------------------------------
  // FIX #31, #45 — getDocumentById: auth pindah ke service via _verifyAccess
  // -----------------------------------------------------------------
  describe("[FIX #31, #45] getDocumentById delegates auth ke _verifyAccess", () => {
    it("Throw NotFound 404 bila repo return null (record tidak ada)", async () => {
      mockDocumentRepository.findById.mockResolvedValue(null);

      await expect(service.getDocumentById(documentId, userId))
        .rejects.toMatchObject({ statusCode: 404 });
    });

    it("Throw Forbidden 403 bila user bukan owner/member/signer (repo skrg return doc apa adanya)", async () => {
      mockDocumentRepository.findById.mockResolvedValue({
        id: documentId,
        userId: "other-owner",
        signerRequests: [],
        versions: [],
        currentVersion: { signaturesPersonal: [], packages: [] },
      });

      await expect(service.getDocumentById(documentId, userId))
        .rejects.toMatchObject({ statusCode: 403 });
    });

    it("Owner lolos _verifyAccess dan return doc", async () => {
      const doc = {
        id: documentId,
        userId,
        signerRequests: [],
        versions: [],
        currentVersion: { signaturesPersonal: [], packages: [] },
      };
      mockDocumentRepository.findById.mockResolvedValue(doc);

      const result = await service.getDocumentById(documentId, userId);
      expect(result).toBe(doc);
    });

    it("Group signer lolos _verifyAccess (sebelumnya repo memutuskan ini, sekarang service)", async () => {
      const doc = {
        id: documentId,
        userId: "owner-x",
        signerRequests: [{ userId, status: "PENDING" }],
        versions: [],
        currentVersion: { signaturesPersonal: [], packages: [] },
      };
      mockDocumentRepository.findById.mockResolvedValue(doc);

      const result = await service.getDocumentById(documentId, userId);
      expect(result).toBe(doc);
    });

    it("Personal signer (ada di signaturesPersonal versi sebelumnya) lolos _verifyAccess", async () => {
      const doc = {
        id: documentId,
        userId: "owner-x",
        signerRequests: [],
        versions: [
          { id: "v-1", signaturesPersonal: [{ id: "sig-1", signerId: userId }] },
        ],
        currentVersion: { signaturesPersonal: [], packages: [] },
      };
      mockDocumentRepository.findById.mockResolvedValue(doc);

      const result = await service.getDocumentById(documentId, userId);
      expect(result).toBe(doc);
    });
  });
});

