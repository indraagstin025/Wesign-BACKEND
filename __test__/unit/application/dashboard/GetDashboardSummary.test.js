import { jest } from "@jest/globals";
import GetDashboardSummary from "../../../../src/application/dashboard/queries/GetDashboardSummary.js";
import CommonError from "../../../../src/errors/CommonError.js";

describe("GetDashboardSummary (PERF-10 & PA-04)", () => {
  it("mengembalikan ringkasan counts, actions personal/package, dan recent activities", async () => {
    const dashboardRepository = {
      countAllStatuses: jest.fn().mockResolvedValue({ draft: 1, pending: 2, finalizing: 0, completed: 3 }),
      findPendingSignatures: jest.fn().mockResolvedValue([]),
      findActionRequiredDocuments: jest.fn().mockResolvedValue([
        {
          id: "doc-1",
          title: "Kontrak Kerja",
          status: "draft",
          updatedAt: new Date("2026-12-17T08:00:00Z"),
        },
      ]),
      findPendingPackageSignatures: jest.fn().mockResolvedValue([]),
      findRecentUpdatedDocuments: jest.fn().mockResolvedValue([]),
      findRecentSignatures: jest.fn().mockResolvedValue([]),
      findRecentPackageSignatures: jest.fn().mockResolvedValue([]),
    };

    const useCase = new GetDashboardSummary(dashboardRepository);
    const result = await useCase.execute("user-1");

    expect(dashboardRepository.findActionRequiredDocuments).toHaveBeenCalledWith("user-1", 5);
    expect(result.counts).toEqual({ waiting: 1, process: 2, completed: 3 });
    expect(result.actions).toHaveLength(1);
    expect(result.partial).toBeUndefined();
    expect(result.actions[0]).toEqual(
      expect.objectContaining({
        id: "doc-1",
        type: "draft",
        status: "DRAFT",
      }),
    );
  });

  it("mengembalikan partial=true jika sebagian subquery dashboard gagal (PA-04)", async () => {
    const dashboardRepository = {
      countAllStatuses: jest.fn().mockResolvedValue({ draft: 2, pending: 0, finalizing: 0, completed: 1 }),
      findPendingSignatures: jest.fn().mockRejectedValue(new Error("DB timeout")),
      findActionRequiredDocuments: jest.fn().mockResolvedValue([]),
      findPendingPackageSignatures: jest.fn().mockResolvedValue([]),
      findRecentUpdatedDocuments: jest.fn().mockResolvedValue([]),
      findRecentSignatures: jest.fn().mockResolvedValue([]),
      findRecentPackageSignatures: jest.fn().mockResolvedValue([]),
    };

    const useCase = new GetDashboardSummary(dashboardRepository);
    const result = await useCase.execute("user-1");

    expect(result.partial).toBe(true);
    expect(result.counts).toEqual({ waiting: 2, process: 0, completed: 1 });
    expect(result.actions).toEqual([]);
  });

  it("melempar DatabaseError jika semua subquery dashboard gagal total (PA-04)", async () => {
    const dashboardRepository = {
      countAllStatuses: jest.fn().mockRejectedValue(new Error("DB down")),
      findPendingSignatures: jest.fn().mockRejectedValue(new Error("DB down")),
      findActionRequiredDocuments: jest.fn().mockResolvedValue([]),
      findPendingPackageSignatures: jest.fn().mockResolvedValue([]),
      findRecentUpdatedDocuments: jest.fn().mockRejectedValue(new Error("DB down")),
      findRecentSignatures: jest.fn().mockResolvedValue([]),
      findRecentPackageSignatures: jest.fn().mockResolvedValue([]),
    };

    const useCase = new GetDashboardSummary(dashboardRepository);
    await expect(useCase.execute("user-1")).rejects.toThrow(CommonError);
  });
});
