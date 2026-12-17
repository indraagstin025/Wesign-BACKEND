import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { applySoftDeleteExtension } from "../../../src/infrastructure/prisma/softDeleteMiddleware.js";

describe("softDeleteMiddleware (Batch 2B findUnique Soft-Delete Guard)", () => {
  let extensionConfig;
  let mockPrisma;

  beforeEach(() => {
    const createModelMock = () => ({
      update: jest.fn().mockResolvedValue({ deletedAt: new Date() }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue({ id: "active-1" }),
      findFirstOrThrow: jest.fn().mockResolvedValue({ id: "active-1" }),
    });

    mockPrisma = {
      document: createModelMock(),
      signatureGroup: createModelMock(),
      signaturePersonal: createModelMock(),
      signingPackage: createModelMock(),
      user: createModelMock(),
      $extends: jest.fn((config) => {
        extensionConfig = config;
        return config;
      }),
    };

    applySoftDeleteExtension(mockPrisma);
  });

  it.each(["document", "signatureGroup", "signaturePersonal", "signingPackage"])(
    "mengalihkan %s.findUnique ke findFirst dengan deletedAt: null secara otomatis",
    async (model) => {
      const handler = extensionConfig.query[model].findUnique;
      const rawQuery = jest.fn();

      const res = await handler({
        args: { where: { id: "rec-1" }, include: { versions: true } },
        query: rawQuery,
      });

      expect(res).toEqual({ id: "active-1" });
      expect(rawQuery).not.toHaveBeenCalled();
      expect(mockPrisma[model].findFirst).toHaveBeenCalledWith({
        where: { id: "rec-1", deletedAt: null },
        include: { versions: true },
      });
    }
  );

  it("tetap mengizinkan bypass eksplisit saat where.deletedAt diset (mis. query trash)", async () => {
    const handler = extensionConfig.query.document.findUnique;
    const rawQuery = jest.fn().mockResolvedValue({ id: "deleted-1", deletedAt: new Date() });

    const res = await handler({
      args: { where: { id: "deleted-1", deletedAt: { not: null } } },
      query: rawQuery,
    });

    expect(rawQuery).toHaveBeenCalledTimes(1);
    expect(mockPrisma.document.findFirst).not.toHaveBeenCalled();
    expect(res.id).toBe("deleted-1");
  });

  it("tidak memblokir user.findUnique agar authMiddleware dan registerUser tetap bisa mengecek user.deletedAt secara eksplisit", () => {
    expect(extensionConfig.query.user.findUnique).toBeUndefined();
    expect(typeof extensionConfig.query.user.findFirst).toBe("function");
    expect(typeof extensionConfig.query.user.delete).toBe("function");
  });
});
