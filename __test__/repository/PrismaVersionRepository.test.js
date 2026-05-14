/**
 * Unit Tests for PrismaVersionRepository — fokus pada FIX #32:
 * P2002 (unique constraint) tidak boleh lagi mengembalikan versi existing
 * secara diam-diam; harus melempar `DocumentError.DuplicateVersion`.
 */

import { jest } from "@jest/globals";

import { PrismaVersionRepository } from "../../src/repository/prisma/PrismaVersionRepository.js";
import DocumentError from "../../src/errors/DocumentError.js";
import CommonError from "../../src/errors/CommonError.js";

describe("PrismaVersionRepository.create", () => {
  let mockPrisma;
  let repo;

  beforeEach(() => {
    mockPrisma = {
      document: {
        findUnique: jest.fn(),
      },
      documentVersion: {
        create: jest.fn(),
        findFirst: jest.fn(),
      },
    };
    repo = new PrismaVersionRepository(mockPrisma);
    mockPrisma.document.findUnique.mockResolvedValue({
      userId: "u-owner",
      groupId: null,
      type: "General",
    });
  });

  it("Happy path: meneruskan data dan mengembalikan versi yang baru dibuat", async () => {
    const version = { id: "v-1", documentId: "d-1", hash: "h-1" };
    mockPrisma.documentVersion.create.mockResolvedValue(version);

    const result = await repo.create({
      documentId: "d-1",
      userId: "u-1",
      url: "x.pdf",
      hash: "h-1",
    });

    expect(result).toEqual(version);
    expect(mockPrisma.documentVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        documentId: "d-1",
        userId: "u-1",
        scopeKind: "personal",
        scopeUserId: "u-owner",
        scopeGroupId: null,
        url: "x.pdf",
        hash: "h-1",
        signedFileHash: null,
      }),
    });
  });

  it("[FIX #32] P2002 → throw DocumentError.DuplicateVersion (BUKAN return existing diam-diam)", async () => {
    const p2002 = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    mockPrisma.documentVersion.create.mockRejectedValue(p2002);

    await expect(
      repo.create({ documentId: "d-1", userId: "u-1", url: "x.pdf", hash: "h-1" })
    ).rejects.toMatchObject({
      code: "DOCUMENT_VERSION_ALREADY_EXISTS",
      statusCode: 409,
    });

    // Pastikan TIDAK mencoba findFirst lagi (perilaku lama yg silent fallback)
    expect(mockPrisma.documentVersion.findFirst).not.toHaveBeenCalled();
  });

  it("[FIX #32] P2002 error membawa meta { documentId, hash } untuk debugging caller", async () => {
    const p2002 = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    mockPrisma.documentVersion.create.mockRejectedValue(p2002);

    try {
      await repo.create({ documentId: "d-1", userId: "u-1", url: "x.pdf", hash: "h-1" });
      throw new Error("expected to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DocumentError);
      expect(err.meta).toEqual({ documentId: "d-1", hash: "h-1" });
    }
  });

  it("Error non-P2002 → wrap ke CommonError.DatabaseError", async () => {
    mockPrisma.documentVersion.create.mockRejectedValue(new Error("connection lost"));

    await expect(
      repo.create({ documentId: "d-1", userId: "u-1", url: "x.pdf", hash: "h-1" })
    ).rejects.toMatchObject({
      // CommonError.DatabaseError menggunakan code 500
      statusCode: 500,
    });
  });
});

describe("PrismaVersionRepository — methods #36, #37, #40", () => {
  let mockPrisma;
  let repo;

  beforeEach(() => {
    mockPrisma = {
      documentVersion: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        deleteMany: jest.fn(),
      },
    };
    repo = new PrismaVersionRepository(mockPrisma);
  });

  // ---------------------------------------------------------------
  // FIX #36 — findById nullable (tidak throw NotFound)
  // ---------------------------------------------------------------
  describe("[FIX #36] findById nullable", () => {
    it("Return null bila tidak ada — TIDAK throw NotFound (konsisten dengan konvensi findById nullable)", async () => {
      mockPrisma.documentVersion.findUnique.mockResolvedValue(null);

      const result = await repo.findById("v-x");

      expect(result).toBeNull();
    });

    it("Return version object bila ada", async () => {
      const v = { id: "v-1", documentId: "d-1", url: "v.pdf" };
      mockPrisma.documentVersion.findUnique.mockResolvedValue(v);

      const result = await repo.findById("v-1");
      expect(result).toBe(v);
    });

    it("Wrap error Prisma menjadi CommonError.DatabaseError", async () => {
      mockPrisma.documentVersion.findUnique.mockRejectedValue(new Error("conn timeout"));

      await expect(repo.findById("v-1")).rejects.toMatchObject({
        statusCode: 500,
        code: "DATABASE_ERROR",
      });
    });
  });

  describe("[Phase 6] findGroupByHash", () => {
    it("memakai scope group dan exclude document id", async () => {
      mockPrisma.documentVersion.findFirst.mockResolvedValue({ id: "v-2" });

      await repo.findGroupByHash(1, "hash-1", { excludeDocumentId: "doc-1" });

      expect(mockPrisma.documentVersion.findFirst).toHaveBeenCalledWith({
        where: {
          hash: "hash-1",
          document: {
            groupId: 1,
            NOT: { id: "doc-1" },
          },
        },
      });
    });

    it("wrap error Prisma menjadi CommonError.DatabaseError", async () => {
      mockPrisma.documentVersion.findFirst.mockRejectedValue(new Error("boom"));

      await expect(repo.findGroupByHash(1, "hash-1")).rejects.toBeInstanceOf(CommonError);
    });
  });

  // ---------------------------------------------------------------
  // FIX #40 — findByIdSimple light variant
  // ---------------------------------------------------------------
  describe("[FIX #40] findByIdSimple light variant", () => {
    it("Pakai select bukan include — tidak fetch signaturesPersonal/signaturesGroup/packages", async () => {
      mockPrisma.documentVersion.findUnique.mockResolvedValue({
        id: "v-1",
        url: "v.pdf",
        documentId: "d-1",
      });

      await repo.findByIdSimple("v-1");

      const callArg = mockPrisma.documentVersion.findUnique.mock.calls[0][0];
      expect(callArg.where).toEqual({ id: "v-1" });
      expect(callArg.select).toBeDefined();
      // pastikan NO heavy include
      expect(callArg.include).toBeUndefined();
      expect(callArg.select.signaturesPersonal).toBeUndefined();
      expect(callArg.select.signaturesGroup).toBeUndefined();
      expect(callArg.select.packages).toBeUndefined();
    });

    it("Return null bila tidak ada", async () => {
      mockPrisma.documentVersion.findUnique.mockResolvedValue(null);

      const result = await repo.findByIdSimple("v-x");
      expect(result).toBeNull();
    });
  });

  // ---------------------------------------------------------------
  // FIX #40 — findAllIdsByDocumentId light + ASC ordering
  // ---------------------------------------------------------------
  describe("[FIX #40] findAllIdsByDocumentId light variant", () => {
    it("Hanya select id, url, createdAt dan order ASC", async () => {
      mockPrisma.documentVersion.findMany.mockResolvedValue([]);

      await repo.findAllIdsByDocumentId("d-1");

      const callArg = mockPrisma.documentVersion.findMany.mock.calls[0][0];
      expect(callArg.where).toEqual({ documentId: "d-1" });
      expect(callArg.orderBy).toEqual({ createdAt: "asc" });
      expect(callArg.select).toEqual({ id: true, url: true, createdAt: true });
      expect(callArg.include).toBeUndefined();
    });

    it("Return array hasil findMany apa adanya", async () => {
      const data = [
        { id: "v-1", url: "v1.pdf", createdAt: new Date() },
        { id: "v-2", url: "v2.pdf", createdAt: new Date() },
      ];
      mockPrisma.documentVersion.findMany.mockResolvedValue(data);

      const result = await repo.findAllIdsByDocumentId("d-1");
      expect(result).toBe(data);
    });
  });

  // ---------------------------------------------------------------
  // FIX #37 — deleteManyByIds (bulk delete)
  // ---------------------------------------------------------------
  describe("[FIX #37] deleteManyByIds bulk delete", () => {
    it("Pakai deleteMany dengan id IN (...)", async () => {
      mockPrisma.documentVersion.deleteMany.mockResolvedValue({ count: 3 });

      const result = await repo.deleteManyByIds(["v-1", "v-2", "v-3"]);

      expect(mockPrisma.documentVersion.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ["v-1", "v-2", "v-3"] } },
      });
      expect(result).toEqual({ count: 3 });
    });

    it("Return count: 0 untuk array kosong tanpa hit DB", async () => {
      const result = await repo.deleteManyByIds([]);

      expect(result).toEqual({ count: 0 });
      expect(mockPrisma.documentVersion.deleteMany).not.toHaveBeenCalled();
    });

    it("Return count: 0 untuk input non-array tanpa hit DB", async () => {
      const result = await repo.deleteManyByIds(null);

      expect(result).toEqual({ count: 0 });
      expect(mockPrisma.documentVersion.deleteMany).not.toHaveBeenCalled();
    });

    it("Wrap error Prisma menjadi CommonError.DatabaseError", async () => {
      mockPrisma.documentVersion.deleteMany.mockRejectedValue(new Error("conn timeout"));

      await expect(repo.deleteManyByIds(["v-1"])).rejects.toMatchObject({
        statusCode: 500,
        code: "DATABASE_ERROR",
      });
    });
  });
});
