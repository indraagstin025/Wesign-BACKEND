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
jest.mock("../../src/application/group-management/GroupCacheHelper.js", () => ({
  invalidateGroupDocumentMutationCache: jest.fn().mockResolvedValue(undefined),
}));

import { GroupDocumentService } from "../../src/services/groupDocumentService.js";
import CommonError from "../../src/errors/CommonError.js";
import DocumentError from "../../src/errors/DocumentError.js";
import { invalidateGroupDocumentMutationCache } from "../../src/application/group-management/GroupCacheHelper.js";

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
      findByIdSimple: jest.fn(),
      findGroupDocumentById: jest.fn(),
      countByGroupId: jest.fn(),
      update: jest.fn().mockResolvedValue({ id: documentId, status: "pending" }),
    };

    mockVersionRepository = {
      findGroupByHash: jest.fn(),
    };

    mockGroupMemberRepository = {
      findByGroupAndUser: jest.fn(),
      findManyByGroupAndUserIds: jest.fn((groupIdArg, userIds) =>
        Promise.resolve(userIds.map((userId) => ({ groupId: groupIdArg, userId })))
      ),
    };

    mockGroupDocumentSignerRepository = {
      findAllByDocumentId: jest.fn().mockResolvedValue([]),
      replacePendingSigners: jest.fn().mockResolvedValue({ removed: 0, added: 0 }),
      deleteByDocumentId: jest.fn(),
      countPendingSigners: jest.fn(),
      countRejectedSigners: jest.fn(),
      // Untuk memastikan implementasi lama TIDAK dipakai lagi
      deleteSpecificSigner: jest.fn(),
      createSigners: jest.fn(),
    };

    mockGroupSignatureRepository = {
      findAllByVersionId: jest.fn(),
    };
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

  function mockCurrentSigners(signers = []) {
    mockGroupDocumentSignerRepository.findAllByDocumentId.mockResolvedValue(signers);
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
      })
    );
    mockCurrentSigners([{ userId: "u1", status: "SIGNED", user: { name: "User Satu" } }]);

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
      })
    );
    mockCurrentSigners([
      { userId: "u1", status: "PENDING" },
      { userId: "u2", status: "PENDING" },
    ]);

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
      })
    );
    mockCurrentSigners([{ userId: "u1", status: "PENDING" }]);

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u1"]);

    expect(mockGroupDocumentSignerRepository.replacePendingSigners).not.toHaveBeenCalled();
  });

  it("Tidak lagi memakai deleteSpecificSigner / createSigners terpisah (regression guard FIX #10)", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
      })
    );
    mockCurrentSigners([{ userId: "u1", status: "PENDING" }]);

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u2"]);

    expect(mockGroupDocumentSignerRepository.deleteSpecificSigner).not.toHaveBeenCalled();
    expect(mockGroupDocumentSignerRepository.createSigners).not.toHaveBeenCalled();
  });

  it("Set status DRAFT bila signer kosong setelah update", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
      })
    );
    mockCurrentSigners([{ userId: "u1", status: "PENDING" }]);

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, []);

    expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { status: "draft" });
  });

  it("Set status PENDING bila signer baru ditambahkan ke dokumen draft", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "draft",
      })
    );
    mockCurrentSigners([]);

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u1", "u2"]);

    expect(mockDocumentRepository.update).toHaveBeenCalledWith(documentId, { status: "pending" });
  });

  it("Mengirim notifikasi hanya untuk signer baru (toAdd), bukan toRemove", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
      })
    );
    mockCurrentSigners([{ userId: "u1", status: "PENDING" }]);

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
      })
    );
    mockCurrentSigners([
      { userId: "u1", status: "PENDING" },
      { userId: "u2", status: "PENDING" },
    ]);

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u1"]);

    expect(mockNotificationService.notifySigners).not.toHaveBeenCalled();
  });

  it("Emit socket event ke room grup setelah update sukses", async () => {
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
      })
    );
    mockCurrentSigners([{ userId: "u1", status: "PENDING" }]);

    await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u2"]);

    expect(mockIo.to).toHaveBeenCalledWith(`group_${groupId}`);
    expect(mockIo.emit).toHaveBeenCalledWith(
      "group_document_update",
      expect.objectContaining({ action: "signer_update", documentId })
    );
  });

  it("GD-05: non-member tidak boleh upload dokumen grup dan file belum diproses", async () => {
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);
    const uploadSpy = jest.spyOn(service.uploadPipeline, "upload");

    await expect(
      service.createGroupDocument("outsider-1", groupId, { buffer: Buffer.from("pdf") }, "Dokumen", [])
    ).rejects.toBeInstanceOf(CommonError);

    expect(uploadSpy).not.toHaveBeenCalled();
    expect(mockVersionRepository.findGroupByHash).not.toHaveBeenCalled();
  });

  it("GD-06: signer biasa tidak boleh update daftar penanda tangan", async () => {
    const signerId = "signer-1";
    mockDocumentRepository.findById.mockResolvedValue(
      buildDoc({
        status: "pending",
        signerRequests: [{ userId: signerId, status: "PENDING" }],
      })
    );
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "signer" });

    await expect(
      service.updateGroupDocumentSigners(groupId, documentId, signerId, ["u1"])
    ).rejects.toBeInstanceOf(DocumentError);

    expect(mockGroupDocumentSignerRepository.findAllByDocumentId).not.toHaveBeenCalled();
    expect(mockGroupDocumentSignerRepository.replacePendingSigners).not.toHaveBeenCalled();
  });

  it("GD-06: signer biasa tidak boleh unassign dokumen grup", async () => {
    const signerId = "signer-1";
    mockDocumentRepository.findByIdSimple.mockResolvedValue({
      id: documentId,
      groupId,
      userId: adminUserId,
      title: "Dokumen",
      signerRequests: [{ userId: signerId, status: "PENDING" }],
    });
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "signer" });

    await expect(
      service.unassignDocumentFromGroup(groupId, documentId, signerId)
    ).rejects.toBeInstanceOf(DocumentError);

    expect(mockGroupDocumentSignerRepository.deleteByDocumentId).not.toHaveBeenCalled();
    expect(mockDocumentRepository.update).not.toHaveBeenCalled();
  });

  it("GD-06: signer biasa tidak boleh finalize dokumen grup", async () => {
    const signerId = "signer-1";
    mockDocumentRepository.findGroupDocumentById.mockResolvedValue({
      id: documentId,
      groupId,
      userId: adminUserId,
      status: "pending",
      currentVersionId: "version-1",
      currentVersion: { id: "version-1" },
      signerRequests: [{ userId: signerId, status: "SIGNED" }],
    });
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "signer" });

    await expect(
      service.finalizeGroupDocument(groupId, documentId, signerId, { idempotencyKey: "idem-1" })
    ).rejects.toBeInstanceOf(DocumentError);

    expect(mockGroupDocumentSignerRepository.countPendingSigners).not.toHaveBeenCalled();
    expect(mockGroupSignatureRepository.findAllByVersionId).not.toHaveBeenCalled();
  });

  it("GD-21: member grup bisa mengambil detail satu dokumen grup", async () => {
    const documentDetail = {
      id: documentId,
      groupId,
      title: "Dokumen",
      signerRequests: [],
    };
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "member" });
    mockDocumentRepository.findGroupDocumentById.mockResolvedValue(documentDetail);

    const result = await service.getGroupDocumentDetail(groupId, documentId, adminUserId);

    expect(result).toEqual(documentDetail);
    expect(mockDocumentRepository.findGroupDocumentById).toHaveBeenCalledWith(
      documentId,
      groupId,
      expect.objectContaining({
        include: expect.objectContaining({
          currentVersion: true,
          signerRequests: expect.any(Object),
        }),
      }),
    );
  });

  it("GD-21: non-member tidak boleh mengambil detail dokumen grup", async () => {
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue(null);

    await expect(
      service.getGroupDocumentDetail(groupId, documentId, "outsider-1")
    ).rejects.toBeInstanceOf(CommonError);

    expect(mockDocumentRepository.findGroupDocumentById).not.toHaveBeenCalled();
  });

  it("GD-07: memakai createGroupDocumentAtomic saat workflow repository tersedia", async () => {
    const workflowRepository = {
      createGroupDocumentAtomic: jest.fn().mockResolvedValue({ id: documentId, title: "Dokumen" }),
    };
    service.groupDocumentWorkflowRepository = workflowRepository;
    service.uploadPipeline.upload = jest.fn().mockResolvedValue({ hash: "hash-1", filePath: "group/doc.pdf" });
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({
      role: "admin_group",
      group: { name: "Tim QA" },
    });

    const result = await service.createGroupDocument(adminUserId, groupId, { buffer: Buffer.from("pdf") }, "Dokumen", ["u1"]);

    expect(result).toEqual({ id: documentId, title: "Dokumen" });
    expect(workflowRepository.createGroupDocumentAtomic).toHaveBeenCalledWith(expect.objectContaining({
      userId: adminUserId,
      groupId,
      title: "Dokumen",
      url: "group/doc.pdf",
      hash: "hash-1",
      signerUserIds: ["u1"],
    }));
    expect(mockVersionRepository.findGroupByHash).not.toHaveBeenCalled();
    expect(mockNotificationService.notifySigners).toHaveBeenCalledWith(["u1"], "Dokumen", "Tim QA");
    expect(invalidateGroupDocumentMutationCache).toHaveBeenCalledWith(groupId);
  });

  it("GD-07: membersihkan file upload jika createGroupDocumentAtomic gagal", async () => {
    const workflowRepository = {
      createGroupDocumentAtomic: jest.fn().mockRejectedValue(CommonError.DatabaseError("tx gagal")),
    };
    service.groupDocumentWorkflowRepository = workflowRepository;
    service.uploadPipeline.upload = jest.fn().mockResolvedValue({ hash: "hash-1", filePath: "group/doc.pdf" });
    service.storageCleaner.safeDelete = jest.fn().mockResolvedValue(undefined);
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({
      role: "admin_group",
      group: { name: "Tim QA" },
    });

    await expect(
      service.createGroupDocument(adminUserId, groupId, { buffer: Buffer.from("pdf") }, "Dokumen", [])
    ).rejects.toBeInstanceOf(CommonError);

    expect(service.storageCleaner.safeDelete).toHaveBeenCalledWith("group/doc.pdf");
  });

  it("GD-08: assign memakai assignToGroupAtomic dan tidak membuat signer terpisah", async () => {
    const workflowRepository = {
      assignToGroupAtomic: jest.fn().mockResolvedValue({ id: documentId, groupId, status: "pending" }),
    };
    service.groupDocumentWorkflowRepository = workflowRepository;
    mockDocumentRepository.findByIdSimple.mockResolvedValue({
      id: documentId,
      title: "Dokumen",
      userId: adminUserId,
      status: "draft",
      currentVersionId: "v1",
    });
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({
      role: "admin_group",
      group: { name: "Tim QA" },
    });

    const result = await service.assignDocumentToGroup(documentId, groupId, adminUserId, ["u1"]);

    expect(result).toEqual({ id: documentId, groupId, status: "pending" });
    expect(workflowRepository.assignToGroupAtomic).toHaveBeenCalledWith(expect.objectContaining({
      documentId,
      groupId,
      userId: adminUserId,
      signerUserIds: ["u1"],
    }));
    expect(mockGroupDocumentSignerRepository.createSigners).not.toHaveBeenCalled();
    expect(mockDocumentRepository.update).not.toHaveBeenCalled();
  });

  it("GD-09: unassign memakai unassignFromGroupAtomic dan tidak delete signer/update dokumen terpisah", async () => {
    const workflowRepository = {
      unassignFromGroupAtomic: jest.fn().mockResolvedValue({ id: documentId, groupId: null, status: "draft" }),
    };
    service.groupDocumentWorkflowRepository = workflowRepository;
    mockDocumentRepository.findByIdSimple.mockResolvedValue({
      id: documentId,
      groupId,
      userId: adminUserId,
      title: "Dokumen",
    });

    const result = await service.unassignDocumentFromGroup(groupId, documentId, adminUserId);

    expect(result).toEqual({ id: documentId, groupId: null, status: "draft" });
    expect(workflowRepository.unassignFromGroupAtomic).toHaveBeenCalledWith({ groupId, documentId });
    expect(mockGroupDocumentSignerRepository.deleteByDocumentId).not.toHaveBeenCalled();
    expect(mockDocumentRepository.update).not.toHaveBeenCalled();
  });

  it("GD-10: update signer memakai replaceSignersAndStatusAtomic dan notifikasi hanya toAdd", async () => {
    const workflowRepository = {
      replaceSignersAndStatusAtomic: jest.fn().mockResolvedValue({
        updatedDoc: { id: documentId, status: "pending" },
        toAdd: ["u2"],
        toRemove: ["u1"],
      }),
    };
    service.groupDocumentWorkflowRepository = workflowRepository;
    mockDocumentRepository.findById.mockResolvedValue({
      id: documentId,
      groupId,
      userId: adminUserId,
      title: "Dokumen",
      status: "pending",
      group: { name: "Tim QA" },
    });

    const result = await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u2"]);

    expect(result).toEqual({ id: documentId, status: "pending" });
    expect(workflowRepository.replaceSignersAndStatusAtomic).toHaveBeenCalledWith({
      groupId,
      documentId,
      newUserIds: ["u2"],
    });
    expect(mockGroupDocumentSignerRepository.replacePendingSigners).not.toHaveBeenCalled();
    expect(mockDocumentRepository.update).not.toHaveBeenCalled();
    expect(mockNotificationService.notifySigners).toHaveBeenCalledWith(["u2"], "Dokumen", "Tim QA");
    expect(invalidateGroupDocumentMutationCache).toHaveBeenCalledWith(groupId);
  });

  it("GD-11: kegagalan notifikasi tidak membatalkan write utama", async () => {
    const workflowRepository = {
      createGroupDocumentAtomic: jest.fn().mockResolvedValue({ id: documentId, title: "Dokumen" }),
    };
    service.groupDocumentWorkflowRepository = workflowRepository;
    service.uploadPipeline.upload = jest.fn().mockResolvedValue({ hash: "hash-1", filePath: "group/doc.pdf" });
    mockGroupMemberRepository.findByGroupAndUser.mockResolvedValue({
      role: "admin_group",
      group: { name: "Tim QA" },
    });
    mockNotificationService.notifySigners.mockRejectedValue(new Error("whatsapp down"));

    const result = await service.createGroupDocument(adminUserId, groupId, { buffer: Buffer.from("pdf") }, "Dokumen", ["u1"]);

    expect(result).toEqual({ id: documentId, title: "Dokumen" });
    expect(workflowRepository.createGroupDocumentAtomic).toHaveBeenCalled();
  });

  it("GD-11: kegagalan realtime emit tidak membatalkan write utama", async () => {
    const workflowRepository = {
      replaceSignersAndStatusAtomic: jest.fn().mockResolvedValue({
        updatedDoc: { id: documentId, status: "pending" },
        toAdd: [],
        toRemove: [],
      }),
    };
    service.groupDocumentWorkflowRepository = workflowRepository;
    service.realtimeEmitter = {
      emitToGroup: jest.fn(() => {
        throw new Error("socket down");
      }),
    };
    mockDocumentRepository.findById.mockResolvedValue({
      id: documentId,
      groupId,
      userId: adminUserId,
      title: "Dokumen",
      status: "pending",
      group: { name: "Tim QA" },
    });

    const result = await service.updateGroupDocumentSigners(groupId, documentId, adminUserId, ["u1"]);

    expect(result).toEqual({ id: documentId, status: "pending" });
    expect(service.realtimeEmitter.emitToGroup).toHaveBeenCalled();
  });

  it("GD-14: finalize grup selalu queue-only walau signingMode sync dikirim", async () => {
    service.signingJobService = {
      enqueueJob: jest.fn().mockResolvedValue({
        jobId: "job-1",
        status: "queued",
        reused: false,
      }),
    };
    mockPdfService.generateSignedPdf = jest.fn();
    mockDocumentRepository.findGroupDocumentById.mockResolvedValue({
      id: documentId,
      groupId,
      userId: adminUserId,
      status: "pending",
      currentVersionId: "version-1",
      currentVersion: { id: "version-1" },
      signerRequests: [],
    });
    mockGroupDocumentSignerRepository.countPendingSigners.mockResolvedValue(0);
    mockGroupDocumentSignerRepository.countRejectedSigners.mockResolvedValue(0);
    mockGroupSignatureRepository.findAllByVersionId.mockResolvedValue([
      {
        id: "sig-1",
        signerId: "u1",
        status: "final",
        signatureImageUrl: "data:image/png;base64,abc",
        pageNumber: 1,
        positionX: 10,
        positionY: 20,
        width: 100,
        height: 40,
        method: "canvas",
        signedAt: new Date("2026-01-01T00:00:00.000Z"),
        signer: { name: "User Satu", email: "u1@example.test" },
      },
    ]);

    const result = await service.finalizeGroupDocument(groupId, documentId, adminUserId, {
      idempotencyKey: "idem-queue-1",
      signingMode: "sync",
    });

    expect(result).toEqual({
      jobId: "job-1",
      status: "queued",
      reused: false,
      mode: "job",
    });
    expect(service.signingJobService.enqueueJob).toHaveBeenCalledWith(expect.objectContaining({
      type: "group_finalize",
      userId: adminUserId,
      documentId,
      groupId,
      idempotencyKey: "idem-queue-1",
    }));
    expect(invalidateGroupDocumentMutationCache).toHaveBeenCalledWith(groupId);
    expect(mockPdfService.generateSignedPdf).not.toHaveBeenCalled();
  });
});
