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
      documentVersion: {
        create: jest.fn(),
        findFirst: jest.fn(),
      },
    };
    repo = new PrismaVersionRepository(mockPrisma);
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
