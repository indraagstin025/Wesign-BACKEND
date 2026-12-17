import { jest } from "@jest/globals";
import { cleanupOldApiLogs } from "../../../src/cron/cleanupOldApiLogs.js";

describe("cleanupOldApiLogs cron (PERF-03)", () => {
  it("skip deleteMany jika belum ada api_request_logs melewati masa retensi", async () => {
    const mockPrisma = {
      apiRequestLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        deleteMany: jest.fn(),
      },
    };

    const res = await cleanupOldApiLogs(mockPrisma, 30);

    expect(res).toEqual({ deletedCount: 0 });
    expect(mockPrisma.apiRequestLog.findFirst).toHaveBeenCalledTimes(1);
    expect(mockPrisma.apiRequestLog.deleteMany).not.toHaveBeenCalled();
  });

  it("menghapus log yang lebih tua dari cutoff retensi", async () => {
    const beforeCall = Date.now();
    const mockPrisma = {
      apiRequestLog: {
        findFirst: jest.fn().mockResolvedValue({ id: "old-1" }),
        deleteMany: jest.fn().mockResolvedValue({ count: 145 }),
      },
    };

    const res = await cleanupOldApiLogs(mockPrisma, 14);

    expect(res).toEqual({ deletedCount: 145 });
    const callArg = mockPrisma.apiRequestLog.deleteMany.mock.calls[0][0];
    const cutoff = callArg.where.createdAt.lt.getTime();
    const expectedCutoff = beforeCall - 14 * 24 * 60 * 60 * 1000;
    expect(Math.abs(cutoff - expectedCutoff)).toBeLessThan(5000);
  });
});
