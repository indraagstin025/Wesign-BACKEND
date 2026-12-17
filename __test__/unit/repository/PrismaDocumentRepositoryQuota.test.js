import { jest } from "@jest/globals";
import { PrismaDocumentRepository } from "../../../src/repository/prisma/PrismaDocumentRepository.js";
import DocumentError from "../../../src/errors/DocumentError.js";
import { USER_QUOTAS } from "../../../src/config/constants.js";
import { DocumentScope, scopeToWhere } from "../../../src/domain/DocumentScope.js";

const buildTx = () => ({
  $queryRaw: jest.fn().mockResolvedValue([{ id: "u-1" }]),
  documentVersion: {
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockResolvedValue({ id: "v-1" }),
  },
  document: {
    findFirst: jest.fn().mockResolvedValue(null),
    count: jest.fn().mockResolvedValue(0),
    create: jest.fn().mockResolvedValue({ id: "d-1", userId: "u-1" }),
    update: jest.fn().mockResolvedValue({ id: "d-1", userId: "u-1" }),
  },
});

const buildRepository = (tx) => {
  const prisma = {
    $transaction: jest.fn(async (callback) => callback(tx)),
  };
  return new PrismaDocumentRepository(prisma);
};

describe("PrismaDocumentRepository - kuota dokumen personal", () => {
  it("menolak dokumen personal ke-201 di dalam transaksi", async () => {
    const tx = buildTx();
    tx.document.count.mockResolvedValue(USER_QUOTAS.MAX_PERSONAL_DOCS);
    const repository = buildRepository(tx);

    await expect(
      repository.createWithFirstVersion("u-1", "Dokumen 201", "u-1/file.pdf", "hash-201")
    ).rejects.toMatchObject({
      code: "PERSONAL_DOCUMENT_QUOTA_EXCEEDED",
      statusCode: 409,
    });

    expect(tx.document.create).not.toHaveBeenCalled();
  });

  it("menghitung dokumen personal dengan scope yang mengecualikan PackageItem dan soft-deleted", async () => {
    const tx = buildTx();
    const repository = buildRepository(tx);

    await repository.createWithFirstVersion("u-1", "Dokumen", "u-1/file.pdf", "hash-1");

    expect(tx.document.count).toHaveBeenCalledWith({
      where: {
        ...scopeToWhere(DocumentScope.personal("u-1")),
        deletedAt: null,
      },
    });
  });

  it("tidak menghitung atau membatasi PackageItem", async () => {
    const tx = buildTx();
    const repository = buildRepository(tx);

    await repository.createWithFirstVersion(
      "u-1",
      "Item Paket",
      "u-1/file.pdf",
      "hash-package",
      "PackageItem"
    );

    expect(tx.document.count).not.toHaveBeenCalled();
    expect(tx.documentVersion.findFirst).not.toHaveBeenCalled();
    expect(tx.document.create).toHaveBeenCalled();
  });

  it("mengunci row user sebelum menghitung kuota", async () => {
    const tx = buildTx();
    const repository = buildRepository(tx);

    await repository.createWithFirstVersion("u-1", "Dokumen", "u-1/file.pdf", "hash-1");

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.document.create).toHaveBeenCalled();
  });

  it("melempar DocumentError dengan pesan kuota yang jelas", () => {
    const error = DocumentError.PersonalDocumentQuotaExceeded(USER_QUOTAS.MAX_PERSONAL_DOCS);

    expect(error.code).toBe("PERSONAL_DOCUMENT_QUOTA_EXCEEDED");
    expect(error.message).toContain(String(USER_QUOTAS.MAX_PERSONAL_DOCS));
  });
});
