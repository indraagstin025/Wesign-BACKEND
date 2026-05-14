/**
 * Unit Tests for GroupDocumentService.updateGroupDocumentSigners
 *
 * Fokus: memastikan perilaku [FIX #10] — refactor multi-delete + create
 * menjadi single transaksi via `replacePendingSigners`.
 */

import { jest } from "@jest/globals";

// Mock pdfjs-dist (ESM) sebelum import service — `DocumentAccessGuard` me-reach
// pdfValidator → pdfjs-dist yang tidak bisa di-parse Jest tanpa transform.
jest.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({}), { virtual: true });
jest.mock("../../src/utils/pdfValidator.js", () => ({
  isPdfEncrypted: jest.fn().mockResolvedValue(false),
  isPdfImageOnly: jest.fn().mockResolvedValue(false),
}));

import { GroupDocumentService } from "../../src/services/groupDocumentService.js";
import CommonError from "../../src/errors/CommonError.js";
import DocumentError from "../../src/errors/DocumentError.js";

describe("GroupDocumentService.updateGroupDocumentSigners", () => {
  let service;
  let mockDocumentRepository;
  let mockVersionRepository;
  let mockGroupMemberRepository;
  let mockGroupDocumentSignerRepository;
  let mockGroupSignatureRepository;
  let mockFileStorage;
  let mockUserService;
  let mockPdfService;
  let mockNotificationService;
  let mockIo;

  const adminUserId = "admin-1";
  const groupId = 1;
  const documentId = "doc-1";

  beforeEach(() => {
    mockDocumentRepository = {
      findById: jest.fn(),
      update: jest.fn().mockResolvedValue({ id: documentId, status: "pending" }),
    };

    mockVersionRepository = {};

    mockGroupMemberRepository = {
      findByGroupAndUser: jest.fn(),
    };

    mockGroupDocumentSignerRepository = {
      replacePendingSigners: jest.fn().mockResolvedValue({ removed: 0, added: 0 }),
      // Untuk memastikan implementasi lama TIDAK dipakai lagi
      deleteSpecificSigner: jest.fn(),
      createSigners: jest.fn(),
    };

    mockGroupSignatureRepository = {};
    mockFileStorage = {};
    mockUserService = {};
    mockPdfService = {};

    mockNotificationService = {
      notifySigners: jest.fn().mockResolvedValue(undefined),
    };

    mockIo = {
      to: jest.fn().mockReturnThis(),
      emit: jest.fn(),
    };

    service = new GroupDocumentService({
      documentRepository: mockDocumentRepository,
      versionRepository: mockVersionRepository,
      groupMemberRepository: mockGroupMemberRepository,
      groupDocumentSignerRepository: mockGroupDocumentSignerRepository,
      groupSignatureRepository: mockGroupSignatureRepository,
      fileStorage: mockFileStorage,
      userService: mockUserService,
      pdfService: mockPdfService,
      notificationService: mockNotificationService,
      io: mockIo,
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  function buildDoc({ status = "draft", signerRequests = [] } = {}) {
    return {
      id: documentId,
      groupId,
      userId: adminUserId, // service _verifyAccess lolos via owner check
      status,
      signerRequests,
      group: { name: "Tim QA" },
    };
  }

  it("Throw NotFound jika dokumen tidak ada di grup", async () => {
    mockDocumentRepository.findById.mockResolvedValue({ id: documentId, groupId: 999, userId: adminUserId });

    await expect(
      service.updateGroupDocumentSigners(groupId, documentId, adminUserId, [])
    ).rejects.toBeInstanceOf(DocumentError);
  });

  it("Throw BadRequest jika dokumen sudah completed", async () => {
    mockDocumentRepository.findById.mockResolvedValue(buildDoc({ status: "completed" }));

    await expect(
      service.updateGroupDocumentSigners(groupId, documentId, adminUserId, [])
    ).rejects.toBeInstanceOf(CommonError);
  });

  it("Throw BadRequest jika mencoba menghapus signer yang sudah SIGNED", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
        signerRequests: [
          { userId: "u1", status: "SIGNED", user: { name: "User Satu" } },
        ],
      })
    );

    await expect(
      service.updateGroupDocumentSigners(groupId, documentId, adminUserId, []) // remove u1
    ).rejects.toBeInstanceOf(CommonError);

    // Pastikan tidak ada operasi DB sama sekali bila validasi gagal.
    expect(mockGroupDocumentSignerRepository.replacePendingSigners).not.toHaveBeenCalled();
    expect(mockDocumentRepository.update).not.toHaveBeenCalled();
  });

  it("Memanggil replacePendingSigners satu kali dengan list add+remove yang benar", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
        signerRequests: [
          { userId: "u1", status: "PENDING" },
          { userId: "u2", status: "PENDING" },
        ],
      })
    );

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u2", "u3", "u4"]);

    expect(mockGroupDocumentSignerRepository.replacePendingSigners).toHaveBeenCalledTimes(1);
    expect(mockGroupDocumentSignerRepository.replacePendingSigners).toHaveBeenCalledWith(
      documentId,
      ["u1"],          // toRemove
      ["u3", "u4"]     // toAdd
    );
  });

  it("Tidak memanggil replacePendingSigners bila tidak ada perubahan", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
        signerRequests: [
          { userId: "u1", status: "PENDING" },
        ],
      })
    );

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u1"]);

    expect(mockGroupDocumentSignerRepository.replacePendingSigners).not.toHaveBeenCalled();
  });

  it("Tidak lagi memakai deleteSpecificSigner / createSigners terpisah (regression guard FIX #10)", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
        signerRequests: [{ userId: "u1", status: "PENDING" }],
      })
    );

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u2"]);

    expect(mockGroupDocumentSignerRepository.deleteSpecificSigner).not.toHaveBeenCalled();
    expect(mockGroupDocumentSignerRepository.createSigners).not.toHaveBeenCalled();
  });

  it("Set status DRAFT bila signer kosong setelah update", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
        signerRequests: [{ userId: "u1", status: "PENDING" }],
      })
    );

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, []);

    expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { status: "draft" });
  });

  it("Set status PENDING bila signer baru ditambahkan ke dokumen draft", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "draft",
        signerRequests: [],
      })
    );

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u1", "u2"]);

    expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { status: "pending" });
  });

  it("Mengirim notifikasi hanya untuk signer baru (toAdd), bukan toRemove", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
        signerRequests: [{ userId: "u1", status: "PENDING" }],
      })
    );

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u2", "u3"]);

    expect(mockNotificationService.notifySigners).toHaveBeenCalledTimes(1);
    expect(mockNotificationService.notifySigners).toHaveBeenCalledWith(
      ["u2", "u3"],
      undefined, // document.title tidak di-set di buildDoc default
      "Tim QA"
    );
  });

  it("Tidak mengirim notifikasi bila hanya menghapus signer", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
        signerRequests: [
          { userId: "u1", status: "PENDING" },
          { userId: "u2", status: "PENDING" },
        ],
      })
    );

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u1"]);

    expect(mockNotificationService.notifySigners).not.toHaveBeenCalled();
  });

  it("Emit socket event ke room grup setelah update sukses", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
        signerRequests: [{ userId: "u1", status: "PENDING" }],
      })
    );

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u2"]);

    expect(mockIo.to).toHaveBeenCalledWith(`group_${groupId}`);
    expect(mockIo.emit).toHaveBeenCalledWith(
      "group_document_update",
      expect.objectContaining({ action: "signer_update", documentId })
    );
  });
});

