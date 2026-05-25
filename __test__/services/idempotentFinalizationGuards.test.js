/**
 * @file idempotentFinalizationGuards.test.js
 * @description Unit tests untuk idempotent guard pada flow finalisasi/signing.
 *
 * Bagian dari Phase 4 [`docs/network-idempotent-finalization-plan.md`]:
 *  - "Tambahkan automated test group finalize"
 *  - "Tambahkan automated test signing/package"
 *
 * Cakupan:
 *  - GroupDocumentUseCases.finalizeGroupDocument: completed guard, no
 *    duplicate version, retry tetap return existing.
 *  - SignatureService.addPersonalSignature: retry pada document completed.
 *  - PackageUseCases.signPackage: retry pada package completed.
 *  - GroupSignatureService.signDocument: retry signer yang sudah SIGNED.
 *  - networkReliabilityMetrics: counter terupdate pada flow di atas.
 */

import { jest } from "@jest/globals";

// Mock pdfjs-dist (ESM) sebelum import service yang bergantung padanya
jest.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({}), { virtual: true });
jest.mock("../../src/utils/pdfValidator.js", () => ({
  isPdfEncrypted: jest.fn().mockResolvedValue(false),
  isPdfImageOnly: jest.fn().mockResolvedValue(false),
}));

import { GroupDocumentUseCases } from "../../src/application/group-documents/GroupDocumentUseCases.js";
import { GroupService } from "../../src/services/groupService.js";
import { SignatureService } from "../../src/services/signatureService.js";
import { PackageUseCases } from "../../src/application/packages/PackageUseCases.js";
import { GroupSignatureService } from "../../src/services/groupSignatureService.js";
import { metrics } from "../../src/lib/networkReliabilityMetrics.js";
import { DOCUMENT_STATUS } from "../../src/config/constants.js";

beforeEach(() => {
  metrics.reset();
});

// ===========================================================================
// GroupDocumentUseCases.finalizeGroupDocument
// ===========================================================================
describe("GroupDocumentUseCases.finalizeGroupDocument idempotent guard", () => {
  const groupId = 1;
  const documentId = "doc-1";
  const userId = "user-1";

  const buildDeps = () => ({
    documentRepository: {
      findGroupDocumentById: jest.fn(),
      update: jest.fn(),
    },
    versionRepository: {
      create: jest.fn(),
    },
    groupMemberRepository: {
      findByGroupAndUser: jest
        .fn()
        .mockResolvedValue({ role: "admin_group" }),
    },
    groupDocumentSignerRepository: {
      countPendingSigners: jest.fn(),
      countRejectedSigners: jest.fn(),
    },
    groupSignatureRepository: {
      findAllByVersionId: jest.fn(),
      findFinalAccessCodeByDocumentId: jest.fn(),
      update: jest.fn(),
    },
    fileStorage: { uploadDocument: jest.fn(), deleteFile: jest.fn() },
    userService: { findById: jest.fn() },
    pdfService: { generateSignedPdf: jest.fn() },
    notificationService: { notifySigners: jest.fn() },
    io: null,
  });

  it("Harus return existing final tanpa generate ulang PDF jika dokumen sudah COMPLETED", async () => {
    const deps = buildDeps();
    const completedDoc = {
      id: documentId,
      groupId,
      status: DOCUMENT_STATUS.COMPLETED,
      signedFileUrl: "https://signed.example/final.pdf",
      currentVersionId: "v-final",
      currentVersion: { id: "v-final", url: "https://signed.example/final.pdf" },
      group: { admin: { id: userId } },
    };
    deps.documentRepository.findGroupDocumentById.mockResolvedValue(completedDoc);
    deps.groupSignatureRepository.findFinalAccessCodeByDocumentId.mockResolvedValue("ABC123");

    const useCases = new GroupDocumentUseCases(deps);
    const result = await useCases.finalizeGroupDocument(groupId, documentId, userId);

    expect(result.alreadyFinalized).toBe(true);
    expect(result.url).toBe("https://signed.example/final.pdf");
    expect(result.accessCode).toBe("ABC123");
    expect(deps.pdfService.generateSignedPdf).not.toHaveBeenCalled();
    expect(deps.versionRepository.create).not.toHaveBeenCalled();
    expect(deps.documentRepository.update).not.toHaveBeenCalled();

    expect(metrics.snapshot()["group_finalize.already_completed"]).toBe(1);
  });

  it("Harus return existing dengan accessCode null bila tidak tersedia", async () => {
    const deps = buildDeps();
    deps.documentRepository.findGroupDocumentById.mockResolvedValue({
      id: documentId,
      groupId,
      status: DOCUMENT_STATUS.COMPLETED,
      signedFileUrl: null,
      currentVersionId: "v-final",
      currentVersion: { id: "v-final", url: "https://signed.example/v.pdf" },
      group: { admin: { id: userId } },
    });
    deps.groupSignatureRepository.findFinalAccessCodeByDocumentId.mockResolvedValue(null);

    const useCases = new GroupDocumentUseCases(deps);
    const result = await useCases.finalizeGroupDocument(groupId, documentId, userId);

    expect(result.alreadyFinalized).toBe(true);
    expect(result.url).toBe("https://signed.example/v.pdf");
    expect(result.accessCode).toBeNull();
  });

  it("Harus aman saat repository tidak punya findFinalAccessCodeByDocumentId (optional chaining)", async () => {
    const deps = buildDeps();
    deps.groupSignatureRepository = {
      findAllByVersionId: jest.fn(),
      // sengaja tidak provide findFinalAccessCodeByDocumentId
      update: jest.fn(),
    };
    deps.documentRepository.findGroupDocumentById.mockResolvedValue({
      id: documentId,
      groupId,
      status: DOCUMENT_STATUS.COMPLETED,
      signedFileUrl: "https://signed.example/final.pdf",
      currentVersionId: "v-final",
      currentVersion: { id: "v-final" },
      group: { admin: { id: userId } },
    });

    const useCases = new GroupDocumentUseCases(deps);
    const result = await useCases.finalizeGroupDocument(groupId, documentId, userId);

    expect(result.alreadyFinalized).toBe(true);
    expect(result.accessCode).toBeNull();
  });
});

// ===========================================================================
// SignatureService.addPersonalSignature idempotent guard
// ===========================================================================
describe("SignatureService.addPersonalSignature idempotent guard", () => {
  const userId = "user-1";
  const documentId = "doc-1";
  const versionId = "v-1";

  const buildService = () => {
    const signatureRepository = {
      createMany: jest.fn(),
      update: jest.fn(),
      findFinalAccessCodeByDocumentId: jest.fn(),
    };
    const documentRepository = { update: jest.fn() };
    const versionRepository = {
      findById: jest.fn(),
      findMetadataById: jest.fn(),
      countByDocumentId: jest.fn(),
      create: jest.fn(),
    };
    const pdfService = { generateSignedPdf: jest.fn() };
    const auditService = { log: jest.fn() };
    const userService = { findById: jest.fn() };
    const fileStorage = { uploadDocument: jest.fn() };

    const service = new SignatureService({
      signatureRepository,
      documentRepository,
      versionRepository,
      pdfService,
      auditService,
      userService,
      fileStorage,
    });

    return {
      service,
      signatureRepository,
      documentRepository,
      versionRepository,
      pdfService,
      auditService,
      userService,
      fileStorage,
    };
  };

  const validSignaturePayload = [
    {
      signatureImageUrl: "data:image/png;base64,xxx",
      pageNumber: 1,
      positionX: 10,
      positionY: 20,
      width: 100,
      height: 50,
    },
  ];
  const auditData = { ipAddress: "127.0.0.1", userAgent: "jest" };
  const options = { displayQrCode: true, auditTrailMode: "embedded" };

  it("Harus return existing tanpa generate PDF saat document sudah completed", async () => {
    const ctx = buildService();
    ctx.userService.findById.mockResolvedValue({ id: userId, name: "User", email: "u@e.com" });
    ctx.versionRepository.findById.mockResolvedValue({
      id: versionId,
      documentId,
      document: {
        id: documentId,
        userId,
        status: "completed",
        currentVersionId: "v-final",
        signedFileUrl: "https://signed.example/final.pdf",
      },
    });
    ctx.versionRepository.findMetadataById.mockResolvedValue({
      id: "v-final",
      url: "https://signed.example/final.pdf",
      auditTrailUrl: "https://signed.example/audit.pdf",
    });
    ctx.signatureRepository.findFinalAccessCodeByDocumentId.mockResolvedValue("ABC");

    const result = await ctx.service.addPersonalSignature(
      userId,
      versionId,
      validSignaturePayload,
      auditData,
      options
    );

    expect(result.alreadySigned).toBe(true);
    expect(result.url).toBe("https://signed.example/final.pdf");
    expect(result.accessCode).toBe("ABC");
    expect(result.versionId).toBe("v-final");
    expect(ctx.pdfService.generateSignedPdf).not.toHaveBeenCalled();
    expect(ctx.versionRepository.create).not.toHaveBeenCalled();
    expect(ctx.documentRepository.update).not.toHaveBeenCalled();

    expect(metrics.snapshot()["personal_sign.already_completed"]).toBe(1);
  });

  it("Harus tetap respect strict ownership check sebelum guard idempotent", async () => {
    const ctx = buildService();
    ctx.userService.findById.mockResolvedValue({ id: userId, name: "User", email: "u@e.com" });
    ctx.versionRepository.findById.mockResolvedValue({
      id: versionId,
      documentId,
      document: { id: documentId, userId: "OTHER_USER", status: "completed" },
    });

    await expect(
      ctx.service.addPersonalSignature(userId, versionId, validSignaturePayload, auditData, options)
    ).rejects.toThrow(/izin/i);

    expect(metrics.snapshot()["personal_sign.already_completed"]).toBeUndefined();
  });
});

// ===========================================================================
// PackageUseCases.signPackage idempotent guard
// ===========================================================================
describe("PackageUseCases.signPackage idempotent guard", () => {
  const packageId = "pkg-1";
  const userId = "user-1";

  const buildPackageService = () => {
    const packageRepository = {
      findPackageById: jest.fn(),
      createPackageSignatures: jest.fn(),
      updateSignature: jest.fn(),
      updatePackageStatus: jest.fn(),
      finalizePackageItemDb: jest.fn(),
      deleteSignaturesByIds: jest.fn(),
    };
    const documentRepository = { findById: jest.fn() };
    const versionRepository = {
      countByDocumentId: jest.fn(),
      create: jest.fn(),
      findMetadataById: jest.fn(),
    };
    const pdfService = { generateSignedPdf: jest.fn() };
    const auditService = { log: jest.fn() };
    const userService = { findById: jest.fn() };
    const fileStorage = { uploadDocument: jest.fn(), deleteFile: jest.fn() };

    const service = new PackageUseCases({
      packageRepository,
      documentRepository,
      versionRepository,
      pdfService,
      auditService,
      userService,
      fileStorage,
    });

    return {
      service,
      packageRepository,
      documentRepository,
      versionRepository,
      pdfService,
      auditService,
      userService,
      fileStorage,
    };
  };

  const completedPackage = () => ({
    id: packageId,
    name: "Pkg",
    userId,
    status: "completed",
    documents: [
      {
        id: "pdoc-1",
        packageId,
        signatures: [],
        docVersion: {
          id: "v-final",
          document: { id: "doc-1", title: "Doc", status: "completed" },
        },
      },
      {
        id: "pdoc-2",
        packageId,
        signatures: [],
        docVersion: {
          id: "v-final-2",
          document: { id: "doc-2", title: "Doc 2", status: "completed" },
        },
      },
    ],
  });

  it("Harus return alreadySigned true tanpa generate PDF saat package sudah completed", async () => {
    const ctx = buildPackageService();
    ctx.packageRepository.findPackageById.mockResolvedValue(completedPackage());

    const result = await ctx.service.signPackage(packageId, userId, [], "127.0.0.1");

    expect(result.alreadySigned).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.success).toEqual(["doc-1", "doc-2"]);
    expect(result.failed).toEqual([]);
    expect(ctx.pdfService.generateSignedPdf).not.toHaveBeenCalled();
    expect(ctx.packageRepository.createPackageSignatures).not.toHaveBeenCalled();
    expect(ctx.packageRepository.updatePackageStatus).not.toHaveBeenCalled();

    expect(metrics.snapshot()["package_sign.already_completed"]).toBe(1);
  });
});

// ===========================================================================
// GroupSignatureService.signDocument idempotent guard
// ===========================================================================
describe("GroupSignatureService.signDocument idempotent guard", () => {
  const userId = "user-1";
  const documentId = "doc-1";

  const buildService = () => {
    const groupSignatureRepository = {
      findBySignerAndVersion: jest.fn(),
      signWithTransaction: jest.fn(),
    };
    const groupDocumentSignerRepository = {
      findPendingByUserAndDoc: jest.fn(),
      findByUserAndDoc: jest.fn(),
      countPendingSigners: jest.fn(),
    };
    const documentRepository = { findByIdSimple: jest.fn() };
    const versionRepository = {};
    const groupMemberRepository = {};
    const auditService = { log: jest.fn() };
    const notificationService = { notifyAdminReadyToFinalize: jest.fn() };

    const service = new GroupSignatureService({
      groupSignatureRepository,
      groupDocumentSignerRepository,
      documentRepository,
      versionRepository,
      groupMemberRepository,
      auditService,
      io: null,
      notificationService,
    });

    return {
      service,
      groupSignatureRepository,
      groupDocumentSignerRepository,
      documentRepository,
      auditService,
      notificationService,
    };
  };

  const validPayload = {
    method: "canvas",
    signatureImageUrl: "data:image/png;base64,xxx",
    positionX: 10,
    positionY: 20,
    pageNumber: 1,
    width: 100,
    height: 50,
  };
  const auditData = { ipAddress: "127.0.0.1", userAgent: "jest" };

  it("Harus return alreadySigned true bila signer sudah SIGNED dan signature sudah final", async () => {
    const ctx = buildService();

    ctx.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);
    ctx.groupDocumentSignerRepository.findByUserAndDoc.mockResolvedValue({
      userId,
      status: "SIGNED",
      signatureGroup: {
        id: "sig-final",
        status: "final",
        signatureImageUrl: "data:image/png;base64,xxx",
      },
    });
    ctx.groupDocumentSignerRepository.countPendingSigners.mockResolvedValue(0);

    const result = await ctx.service.signDocument(userId, documentId, validPayload, auditData);

    expect(result.alreadySigned).toBe(true);
    expect(result.id).toBe("sig-final");
    expect(result.readyToFinalize).toBe(true);
    expect(ctx.groupSignatureRepository.signWithTransaction).not.toHaveBeenCalled();

    expect(metrics.snapshot()["group_sign.already_signed"]).toBe(1);
  });

  it("Harus return alreadySigned true dengan readyToFinalize=false bila masih ada signer pending", async () => {
    const ctx = buildService();

    ctx.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);
    ctx.groupDocumentSignerRepository.findByUserAndDoc.mockResolvedValue({
      userId,
      status: "SIGNED",
      signatureGroup: { id: "sig-final", status: "final" },
    });
    ctx.groupDocumentSignerRepository.countPendingSigners.mockResolvedValue(2);

    const result = await ctx.service.signDocument(userId, documentId, validPayload, auditData);

    expect(result.alreadySigned).toBe(true);
    expect(result.readyToFinalize).toBe(false);
    expect(result.remainingSigners).toBe(2);
  });

  it("Harus tetap throw Forbidden bila user tidak terdaftar dan tidak punya signature final", async () => {
    const ctx = buildService();

    ctx.groupDocumentSignerRepository.findPendingByUserAndDoc.mockResolvedValue(null);
    ctx.groupDocumentSignerRepository.findByUserAndDoc.mockResolvedValue(null);

    await expect(
      ctx.service.signDocument(userId, documentId, validPayload, auditData)
    ).rejects.toThrow(/tidak terdaftar/i);

    expect(metrics.snapshot()["group_sign.already_signed"]).toBeUndefined();
  });
});

// ===========================================================================
// networkReliabilityMetrics
// ===========================================================================
describe("networkReliabilityMetrics", () => {
  it("Harus increment counter dan return snapshot", () => {
    metrics.incr("foo", { tag: "bar" });
    metrics.incr("foo");
    metrics.incr("baz", {}, 3);

    const snap = metrics.snapshot();
    expect(snap.foo).toBe(2);
    expect(snap.baz).toBe(3);
  });

  it("Reset harus mengosongkan counter", () => {
    metrics.incr("foo");
    metrics.reset();
    expect(metrics.snapshot()).toEqual({});
  });

  it("Harus aman bila tag bukan object", () => {
    metrics.incr("foo");
    expect(metrics.snapshot().foo).toBe(1);
  });
});

// ===========================================================================
// Realtime emit best-effort
// ===========================================================================
describe("Realtime emit best-effort helpers", () => {
  let warnSpy;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  const throwingIo = () => ({
    to: jest.fn(() => ({
      emit: jest.fn(() => {
        throw new Error("socket down");
      }),
    })),
  });

  it("GroupService._emitToGroup tidak boleh throw saat socket emit gagal", () => {
    const service = new GroupService({}, {}, {}, throwingIo());

    expect(() => {
      service._emitToGroup("group-1", "group_member_update", { ok: true });
    }).not.toThrow();

    expect(warnSpy).toHaveBeenCalled();
  });

  it("GroupSignatureService._emitToGroup tidak boleh throw saat socket emit gagal", () => {
    const service = new GroupSignatureService({
      groupSignatureRepository: {},
      groupDocumentSignerRepository: {},
      documentRepository: {},
      versionRepository: {},
      groupMemberRepository: {},
      auditService: {},
      io: throwingIo(),
    });

    expect(() => {
      service._emitToGroup("group-1", "group_document_update", { ok: true });
    }).not.toThrow();

    expect(warnSpy).toHaveBeenCalled();
  });
});
