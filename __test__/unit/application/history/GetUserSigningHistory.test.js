import { jest } from "@jest/globals";

jest.mock("../../../../src/lib/cache.js", () => ({
  cacheAside: jest.fn((_key, fn) => fn()),
}));

import { cacheAside as mockCacheAside } from "../../../../src/lib/cache.js";
import GetUserSigningHistory from "../../../../src/application/history/queries/GetUserSigningHistory.js";
import { PrismaHistoryRepository } from "../../../../src/repository/prisma/PrismaHistoryRepository.js";
import { createHistoryController } from "../../../../src/controllers/historyController.js";

describe("GetUserSigningHistory & PrismaHistoryRepository (PERF-05 & PA-05)", () => {
  const validUuid = "11111111-1111-4111-8111-111111111111";

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("PrismaHistoryRepository.findAllSigningHistoryPaginated menolak UUID invalid sebelum cast ::uuid", async () => {
    const mockPrisma = { $queryRaw: jest.fn() };
    const repo = new PrismaHistoryRepository(mockPrisma);

    await expect(repo.findAllSigningHistoryPaginated("not-a-uuid", { page: 1, limit: 10 }))
      .rejects.toThrow("User ID tidak valid.");
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("PrismaHistoryRepository.findAllSigningHistoryPaginated mengembalikan rows & total terpaginasi", async () => {
    const mockPrisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: "sig-1",
            type: "PERSONAL",
            documentTitle: "Kontrak A.pdf",
            signedAt: new Date("2026-12-01T10:00:00Z"),
            ipAddress: "127.0.0.1",
          },
        ])
        .mockResolvedValueOnce([{ total: 17 }]),
    };
    const repo = new PrismaHistoryRepository(mockPrisma);

    const res = await repo.findAllSigningHistoryPaginated(validUuid, { page: 2, limit: 10 });

    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(res.total).toBe(17);
    expect(res.data).toHaveLength(1);
    expect(res.data[0].type).toBe("PERSONAL");
  });

  it("GetUserSigningHistory menggunakan findAllSigningHistoryPaginated & cache key per halaman", async () => {
    const mockRepo = {
      findAllSigningHistoryPaginated: jest.fn().mockResolvedValue({
        data: [{ id: "sig-1", type: "GROUP" }],
        total: 25,
      }),
    };
    const useCase = new GetUserSigningHistory(mockRepo);

    const res = await useCase.execute(validUuid, { page: 2, limit: 10 });

    expect(mockCacheAside).toHaveBeenCalledWith(
      `history:user:${validUuid}:p2:l10`,
      expect.any(Function),
      60,
    );
    expect(mockRepo.findAllSigningHistoryPaginated).toHaveBeenCalledWith(validUuid, {
      page: 2,
      limit: 10,
    });
    expect(res).toEqual({
      data: [{ id: "sig-1", type: "GROUP" }],
      meta: {
        total: 25,
        page: 2,
        limit: 10,
        totalPages: 3,
      },
    });
  });

  it("GetUserSigningHistory mode legacy tanpa page/limit memakai bounded paginated query", async () => {
    const mockRepo = {
      findAllSigningHistoryPaginated: jest.fn().mockResolvedValue({
        data: [{ id: "sig-1" }],
        total: 1,
      }),
    };
    const useCase = new GetUserSigningHistory(mockRepo);

    const res = await useCase.execute(validUuid);

    expect(res).toEqual([{ id: "sig-1" }]);
    expect(mockRepo.findAllSigningHistoryPaginated).toHaveBeenCalledWith(validUuid, {
      page: 1,
      limit: 200,
    });
  });

  it("historyController mengembalikan bentuk array pada mode legacy dan { data, meta } saat terpaginasi", async () => {
    const controller = createHistoryController({
      getUserSigningHistory: jest.fn()
        .mockResolvedValueOnce([{ id: "s1" }])
        .mockResolvedValueOnce({ data: [{ id: "s1" }], meta: { total: 1, page: 1, limit: 10, totalPages: 1 } }),
    });

    const json = jest.fn();
    const res = { status: jest.fn(() => ({ json })) };
    const next = jest.fn();

    await controller.getMyHistory({ user: { id: validUuid }, query: {} }, res, next);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ status: "success", data: [{ id: "s1" }] });

    await controller.getMyHistory({ user: { id: validUuid }, query: { page: "1", limit: "10" } }, res, next);
    expect(json).toHaveBeenLastCalledWith({
      status: "success",
      data: [{ id: "s1" }],
      meta: { total: 1, page: 1, limit: 10, totalPages: 1 },
    });
  });
});
