import { jest } from "@jest/globals";
import GetDashboardStats from "../../../../src/application/admin/queries/GetDashboardStats.js";
import { PrismaAdminRepository } from "../../../../src/repository/prisma/PrismaAdminRepository.js";

describe("GetDashboardStats & PrismaAdminRepository.getTrafficStats (PERF-02)", () => {
  it("PrismaAdminRepository.getTrafficStats menggunakan SQL DATE_TRUNC agregat per jam", async () => {
    const mockPrisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        { bucket: new Date(2026, 11, 17, 9, 0, 0), count: 42 },
      ]),
    };
    const repo = new PrismaAdminRepository(mockPrisma);

    const rows = await repo.getTrafficStats();

    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([{ bucket: expect.any(Date), count: 42 }]);
  });

  it("GetDashboardStats memproses format agregat SQL { bucket, count } secara akurat", async () => {
    const mockAdminRepo = {
      getSystemStats: jest.fn().mockResolvedValue({
        totalUsers: 10,
        totalDocuments: 25,
        totalGroups: 3,
        totalSignatures: 50,
      }),
      getTrafficStats: jest.fn().mockResolvedValue([
        { bucket: new Date(2026, 11, 17, 8, 0, 0), count: 12 },
        { bucket: new Date(2026, 11, 17, 14, 0, 0), count: 35 },
      ]),
      getTrendsStats: jest.fn().mockResolvedValue({
        users: 5,
        documents: 10,
        groups: 0,
        verifications: 20,
      }),
    };

    const useCase = new GetDashboardStats(mockAdminRepo);
    const result = await useCase.execute();

    expect(result.counts).toEqual({
      users: 10,
      documents: 25,
      groups: 3,
      verifications: 50,
    });
    expect(result.traffic.find((t) => t.name === "08:00").requests).toBe(12);
    expect(result.traffic.find((t) => t.name === "14:00").requests).toBe(35);
    expect(result.traffic.find((t) => t.name === "00:00").requests).toBe(0);
  });

  it("GetDashboardStats tetap mendukung fallback format lama { createdAt }", async () => {
    const mockAdminRepo = {
      getSystemStats: jest.fn().mockResolvedValue({
        totalUsers: 1,
        totalDocuments: 1,
        totalGroups: 0,
        totalSignatures: 1,
      }),
      getTrafficStats: jest.fn().mockResolvedValue([
        { createdAt: new Date(2026, 11, 17, 10, 15, 0) },
        { createdAt: new Date(2026, 11, 17, 10, 45, 0) },
      ]),
      getTrendsStats: jest.fn().mockResolvedValue({}),
    };

    const useCase = new GetDashboardStats(mockAdminRepo);
    const result = await useCase.execute();

    expect(result.traffic.find((t) => t.name === "10:00").requests).toBe(2);
  });
});
