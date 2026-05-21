/**
 * Unit Tests for PrismaDocumentRepository — fokus pada FIX #31, #34, #35, #38, #39, #45.
 */

import { jest } from "@jest/globals";

import { PrismaDocumentRepository } from "../../src/repository/prisma/PrismaDocumentRepository.js";

describe("PrismaDocumentRepository", () => {
  let mockPrisma;
  let repo;

  beforeEach(() => {
    mockPrisma = {
      document: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        count: jest.fn(),
        delete: jest.fn(),
        deleteMany: jest.fn(),
      },
      $transaction: jest.fn().mockImplementation((fnOrArr) => {
        if (typeof fnOrArr === "function") return fnOrArr(mockPrisma);
        return Promise.all(fnOrArr);
      }),
    };
    repo = new PrismaDocumentRepository(mockPrisma);
  });

  // ---------------------------------------------------------------
  // FIX #31, #45, #38 — findById: tidak lagi melakukan otorisasi,
  // tidak ada console.log debug
  // ---------------------------------------------------------------
  describe("[FIX #31, #45, #38] findById tanpa autorisasi & tanpa AuthDebug log", () => {
    it("Return null saat record tidak ada — TIDAK kebocoran null karena unauthorized", async () => {
      mockPrisma.document.findUnique.mockResolvedValue(null);

      const result = await repo.findById("doc-x", "user-1");

      expect(result).toBeNull();
    });

    it("Return doc apa adanya bila record ada (TIDAK ada cabang null untuk unauthorized)", async () => {
      const doc = {
        id: "doc-1",
        userId: "owner-x", // bukan caller — sebelumnya repo akan return null
        currentVersion: { signaturesPersonal: [], packages: [] },
        signerRequests: [],
        versions: [],
      };
      mockPrisma.document.findUnique.mockResolvedValue(doc);

      const result = await repo.findById("doc-1", "user-1");

      expect(result).toBe(doc);
    });

    it("[FIX #38] TIDAK memanggil console.log AuthDebug (auth sudah pindah ke service)", async () => {
      const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
      mockPrisma.document.findUnique.mockResolvedValue({
        id: "doc-1",
        userId: "owner-x",
        currentVersion: { signaturesPersonal: [], packages: [] },
        signerRequests: [],
        versions: [],
      });
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "development";

      await repo.findById("doc-1", "user-1");

      const authDebugCalls = logSpy.mock.calls.filter((args) =>
        args.some((a) => typeof a === "string" && a.includes("[AuthDebug]"))
      );
      expect(authDebugCalls.length).toBe(0);

      process.env.NODE_ENV = prevEnv;
      logSpy.mockRestore();
    });

    it("[FIX #34] Wrap error Prisma menjadi CommonError.DatabaseError", async () => {
      mockPrisma.document.findUnique.mockRejectedValue(new Error("connection timeout"));

      await expect(repo.findById("doc-1", "user-1")).rejects.toMatchObject({
        statusCode: 500,
        code: "DATABASE_ERROR",
      });
    });
  });

  // ---------------------------------------------------------------
  // FIX #35 — update P2025 log warning
  // ---------------------------------------------------------------
  describe("[FIX #35] update mengeluarkan log warning saat P2025", () => {
    it("Log warning + return null saat P2025 (back-compat)", async () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
      const p2025 = Object.assign(new Error("Record not found"), { code: "P2025" });
      mockPrisma.document.update.mockRejectedValue(p2025);

      const result = await repo.update("doc-x", { title: "New" });

      expect(result).toBeNull();
      expect(warnSpy).toHaveBeenCalled();
      const msg = warnSpy.mock.calls[0][0];
      expect(msg).toContain("doc-x");
      expect(msg).toContain("P2025");

      warnSpy.mockRestore();
    });

    it("Wrap error non-P2025 ke CommonError.DatabaseError", async () => {
      mockPrisma.document.update.mockRejectedValue(new Error("boom"));

      await expect(repo.update("doc-x", { title: "New" })).rejects.toMatchObject({
        statusCode: 500,
        code: "DATABASE_ERROR",
      });
    });

    it("Happy path: pass data + currentVersionId connect", async () => {
      mockPrisma.document.update.mockResolvedValue({ id: "doc-1" });

      await repo.update("doc-1", { title: "T", currentVersionId: "v-7" });

      expect(mockPrisma.document.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "doc-1" },
          data: expect.objectContaining({
            title: "T",
            currentVersion: { connect: { id: "v-7" } },
          }),
        })
      );
    });

    it("Happy path: currentVersionId null → disconnect", async () => {
      mockPrisma.document.update.mockResolvedValue({ id: "doc-1" });

      await repo.update("doc-1", { currentVersionId: null });

      expect(mockPrisma.document.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            currentVersion: { disconnect: true },
          }),
        })
      );
    });
  });

  // ---------------------------------------------------------------
  // FIX #39 — deleteById: pakai delete (bukan deleteMany di PK unique)
  // ---------------------------------------------------------------
  describe("[FIX #39] deleteById pakai delete bukan deleteMany", () => {
    it("Pakai prisma.document.delete (bukan deleteMany)", async () => {
      mockPrisma.document.delete.mockResolvedValue({ id: "doc-1" });

      await repo.deleteById("doc-1");

      expect(mockPrisma.document.delete).toHaveBeenCalledWith({ where: { id: "doc-1" } });
      expect(mockPrisma.document.deleteMany).not.toHaveBeenCalled();
    });

    it("Idempotent: P2025 → return { count: 0 } (back-compat untuk caller yang cek `count`)", async () => {
      const p2025 = Object.assign(new Error("Record not found"), { code: "P2025" });
      mockPrisma.document.delete.mockRejectedValue(p2025);

      const result = await repo.deleteById("doc-x");

      expect(result).toEqual({ count: 0 });
    });

    it("Sukses → return { count: 1 }", async () => {
      mockPrisma.document.delete.mockResolvedValue({ id: "doc-1" });

      const result = await repo.deleteById("doc-1");

      expect(result).toEqual({ count: 1 });
    });

    it("Wrap error non-P2025 ke CommonError.DatabaseError", async () => {
      mockPrisma.document.delete.mockRejectedValue(new Error("boom"));

      await expect(repo.deleteById("doc-1")).rejects.toMatchObject({
        statusCode: 500,
        code: "DATABASE_ERROR",
      });
    });
  });

  // ---------------------------------------------------------------
  // FIX #34 — try/catch wrapper di findFirst, findByIdSimple, findAllByUserId
  // ---------------------------------------------------------------
  describe("[FIX #34] try/catch wrapper konsisten", () => {
    it("findPersonalByTitle wrap error", async () => {
      mockPrisma.document.findFirst.mockRejectedValue(new Error("boom"));
      await expect(repo.findPersonalByTitle("user-1", "Kontrak")).rejects.toMatchObject({
        statusCode: 500,
      });
    });

    it("findGroupByTitle memakai scope group + exclude id", async () => {
      mockPrisma.document.findFirst.mockResolvedValue({ id: "doc-2" });

      await repo.findGroupByTitle(1, "Kontrak", { excludeDocumentId: "doc-1" });

      expect(mockPrisma.document.findFirst).toHaveBeenCalledWith({
        where: {
          groupId: 1,
          title: "Kontrak",
          NOT: { id: "doc-1" },
        },
      });
    });

    it("findGroupDocumentById meneruskan include eksplisit", async () => {
      const include = { currentVersion: true };
      mockPrisma.document.findFirst.mockResolvedValue({ id: "doc-1" });

      await repo.findGroupDocumentById("doc-1", 1, { include });

      expect(mockPrisma.document.findFirst).toHaveBeenCalledWith({
        where: { id: "doc-1", groupId: 1 },
        include,
      });
    });

    it("findByIdSimple wrap error", async () => {
      mockPrisma.document.findUnique.mockRejectedValue(new Error("boom"));
      await expect(repo.findByIdSimple("doc-1")).rejects.toMatchObject({
        statusCode: 500,
      });
    });
  });
});
