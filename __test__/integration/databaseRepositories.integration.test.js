import "dotenv/config";
import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { applySoftDeleteExtension } from "../../src/infrastructure/prisma/softDeleteMiddleware.js";
import { PrismaAdminRepository } from "../../src/repository/prisma/PrismaAdminRepository.js";
import { PrismaHistoryRepository } from "../../src/repository/prisma/PrismaHistoryRepository.js";
import { PrismaSignatureAssetRepository } from "../../src/repository/prisma/PrismaSignatureAssetRepository.js";

describe("PostgreSQL Repository Integration Tests (Milestone 4)", () => {
  const basePrisma = new PrismaClient();
  const prisma = applySoftDeleteExtension(basePrisma);

  const testRunTag = `it_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  let testUserId = null;
  let activeDocId = null;
  let trashedDocId = null;
  let groupId = null;
  let packageId = null;
  let apiLogId = null;
  let dbAvailable = false;

  beforeAll(async () => {
    try {
      await basePrisma.$queryRaw`SELECT 1`;
      dbAvailable = true;
    } catch {
      dbAvailable = false;
      return;
    }

    const user = await basePrisma.user.create({
      data: {
        id: crypto.randomUUID(),
        email: `${testRunTag}@integration.local`,
        name: `Integration User ${testRunTag}`,
        isSuperAdmin: false,
        userStatus: "ACTIVE",
        isVerified: true,
      },
    });
    testUserId = user.id;

    // Dokumen aktif dengan 1 version
    const activeDoc = await basePrisma.document.create({
      data: {
        title: `${testRunTag} Active Contract.pdf`,
        userId: testUserId,
        status: "completed",
      },
    });
    activeDocId = activeDoc.id;

    const activeVersion = await basePrisma.documentVersion.create({
      data: {
        documentId: activeDocId,
        versionNumber: 1,
        userId: testUserId,
        url: `documents/${testUserId}/${testRunTag}-active.pdf`,
        hash: crypto.createHash("sha256").update(`${testRunTag}-active`).digest("hex"),
        signedFileHash: crypto.createHash("sha256").update(`${testRunTag}-active-signed`).digest("hex"),
      },
    });

    // Dokumen yang akan di-soft-delete untuk menguji filter deleted_at IS NULL
    const trashedDoc = await basePrisma.document.create({
      data: {
        title: `${testRunTag} Trashed Doc.pdf`,
        userId: testUserId,
        status: "completed",
        deletedAt: new Date(),
      },
    });
    trashedDocId = trashedDoc.id;

    const trashedVersion = await basePrisma.documentVersion.create({
      data: {
        documentId: trashedDocId,
        versionNumber: 1,
        userId: testUserId,
        url: `documents/${testUserId}/${testRunTag}-trashed.pdf`,
        hash: crypto.createHash("sha256").update(`${testRunTag}-trashed`).digest("hex"),
      },
    });

    // Signatures lintas 3 sumber + 1 pada trashedDoc
    await basePrisma.signaturePersonal.createMany({
      data: [
        {
          documentVersionId: activeVersion.id,
          signerId: testUserId,
          method: "canvas",
          signatureImageUrl: "data:image/png;base64,iVBORw0KGgo=",
          positionX: 10,
          positionY: 10,
          pageNumber: 1,
          status: "SIGNED",
          signedAt: new Date("2026-12-10T10:00:00Z"),
        },
        {
          documentVersionId: trashedVersion.id,
          signerId: testUserId,
          method: "canvas",
          signatureImageUrl: "data:image/png;base64,iVBORw0KGgo=",
          positionX: 10,
          positionY: 10,
          pageNumber: 1,
          status: "SIGNED",
          signedAt: new Date("2026-12-10T11:00:00Z"),
        },
      ],
    });

    const group = await basePrisma.group.create({
      data: {
        name: `Group ${testRunTag}`,
        adminId: testUserId,
      },
    });
    groupId = group.id;

    await basePrisma.signatureGroup.create({
      data: {
        documentVersionId: activeVersion.id,
        signerId: testUserId,
        method: "canvas",
        signatureImageUrl: "data:image/png;base64,iVBORw0KGgo=",
        positionX: 20,
        positionY: 20,
        pageNumber: 1,
        status: "SIGNED",
        signedAt: new Date("2026-12-11T10:00:00Z"),
      },
    });

    const pkg = await basePrisma.signingPackage.create({
      data: {
        userId: testUserId,
        title: `Pkg ${testRunTag}`,
        status: "completed",
      },
    });
    packageId = pkg.id;

    const pdoc = await basePrisma.packageDocument.create({
      data: {
        packageId,
        docVersionId: activeVersion.id,
        order: 1,
      },
    });

    await basePrisma.packageSignature.create({
      data: {
        packageDocumentId: pdoc.id,
        signerId: testUserId,
        method: "canvas",
        signatureImageUrl: "data:image/png;base64,iVBORw0KGgo=",
        pageNumber: 1,
        positionX: 30,
        positionY: 30,
        width: 100,
        height: 40,
        status: "SIGNED",
        signedAt: new Date("2026-12-12T10:00:00Z"),
      },
    });

    const apiLog = await basePrisma.apiRequestLog.create({
      data: {
        userId: testUserId,
        method: "GET",
        endpoint: `/api/integration/${testRunTag}`,
        statusCode: 200,
        duration: 12,
      },
    });
    apiLogId = apiLog.id;
  }, 30_000);

  afterAll(async () => {
    try {
      if (apiLogId) {
        await basePrisma.$executeRaw`DELETE FROM "public"."api_request_logs" WHERE "id" = ${apiLogId}::uuid`;
      }
      if (testUserId) {
        await basePrisma.$executeRaw`DELETE FROM "public"."signature_assets" WHERE "user_id" = ${testUserId}::uuid`;
        await basePrisma.$executeRaw`DELETE FROM "public"."signatures_personal" WHERE "signer_id" = ${testUserId}::uuid`;
        await basePrisma.$executeRaw`DELETE FROM "public"."signatures_group" WHERE "signer_id" = ${testUserId}::uuid`;
        await basePrisma.$executeRaw`DELETE FROM "public"."package_signatures" WHERE "signer_id" = ${testUserId}::uuid`;
      }
      if (packageId) {
        await basePrisma.$executeRaw`DELETE FROM "public"."signing_packages" WHERE "id" = ${packageId}::uuid`;
      }
      if (groupId) {
        await basePrisma.$executeRaw`DELETE FROM "public"."groups" WHERE "id" = ${groupId}`;
      }
      if (trashedDocId) {
        await basePrisma.$executeRaw`DELETE FROM "public"."documents" WHERE "id" = ${trashedDocId}::uuid`;
      }
      if (activeDocId) {
        await basePrisma.$executeRaw`DELETE FROM "public"."documents" WHERE "id" = ${activeDocId}::uuid`;
      }
      if (testUserId) {
        await basePrisma.$executeRaw`DELETE FROM "public"."users" WHERE "id" = ${testUserId}::uuid`;
      }
    } finally {
      await basePrisma.$disconnect();
    }
  }, 30_000);

  it("softDeleteMiddleware menyembunyikan dokumen trashed pada findUnique dan tetap menemukannya via trashed findFirst", async () => {
    if (!dbAvailable) return;

    const viaFindUnique = await prisma.document.findUnique({ where: { id: trashedDocId } });
    const viaTrash = await prisma.document.findFirst({
      where: { id: trashedDocId, deletedAt: { not: null } },
    });
    const activeViaFindUnique = await prisma.document.findUnique({ where: { id: activeDocId } });

    expect(viaFindUnique).toBeNull();
    expect(viaTrash?.id).toBe(trashedDocId);
    expect(activeViaFindUnique?.id).toBe(activeDocId);
  });

  it("PrismaAdminRepository menjalankan paginasi user dan agregasi SQL DATE_TRUNC traffic stats", async () => {
    if (!dbAvailable) return;

    const adminRepo = new PrismaAdminRepository(prisma);
    const userPage = await adminRepo.findAllUsers({ page: 1, limit: 10, search: testRunTag });
    expect(userPage.data).toHaveLength(1);
    expect(userPage.data[0].id).toBe(testUserId);
    expect(userPage.data[0].password).toBeUndefined();

    const createdUser = await adminRepo.createUser({
      email: `${testRunTag}_created@integration.local`,
      password: "Password!123",
      name: `Created User ${testRunTag}`,
      isSuperAdmin: false,
    });
    try {
      expect(createdUser.id).toBeTruthy();
      expect(createdUser.password).toBeUndefined();
      expect(createdUser.email).toBe(`${testRunTag}_created@integration.local`);
    } finally {
      await basePrisma.$executeRaw`DELETE FROM "public"."users" WHERE "id" = ${createdUser.id}::uuid`;
    }

    const buckets = await adminRepo.getTrafficStats();
    expect(Array.isArray(buckets)).toBe(true);
    const totalRequests = buckets.reduce((sum, b) => sum + Number(b.count || 0), 0);
    expect(totalRequests).toBeGreaterThanOrEqual(1);
  });

  it("PrismaHistoryRepository.findAllSigningHistoryPaginated menggabungkan 3 tabel via UNION ALL & mengecualikan dokumen trashed", async () => {
    if (!dbAvailable) return;

    const historyRepo = new PrismaHistoryRepository(prisma);
    const page1 = await historyRepo.findAllSigningHistoryPaginated(testUserId, { page: 1, limit: 2 });

    // Harus tepat 3 signature aktif (1 PACKAGE, 1 GROUP, 1 PERSONAL); signature pada trashedDoc HARUS dikecualikan.
    expect(page1.total).toBe(3);
    expect(page1.data).toHaveLength(2);
    expect(page1.data.map((r) => r.type)).toEqual(["PACKAGE", "GROUP"]);

    const page2 = await historyRepo.findAllSigningHistoryPaginated(testUserId, { page: 2, limit: 2 });
    expect(page2.data).toHaveLength(1);
    expect(page2.data[0].type).toBe("PERSONAL");
  });

  it("PrismaSignatureAssetRepository.createWithDefault menegakkan kuota atomik dengan FOR UPDATE di PostgreSQL", async () => {
    if (!dbAvailable) return;

    const assetRepo = new PrismaSignatureAssetRepository(prisma);

    const created = await assetRepo.createWithDefault(
      {
        userId: testUserId,
        type: "signature",
        imageUrl: "https://cdn.test/it-sig.png",
        storageKey: `signatures/${testUserId}/${testRunTag}.png`,
        isDefault: true,
      },
      true,
      2,
    );
    expect(created.id).toBeTruthy();

    await expect(
      assetRepo.createWithDefault(
        {
          userId: testUserId,
          type: "signature",
          imageUrl: "https://cdn.test/it-sig-2.png",
          storageKey: `signatures/${testUserId}/${testRunTag}-2.png`,
          isDefault: false,
        },
        false,
        1,
      ),
    ).rejects.toThrow("Batas maksimal 1 asset per tipe tercapai");
  });
});
