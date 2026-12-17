import { jest } from "@jest/globals";
import GetDashboardSummary from "../../../../src/application/dashboard/queries/GetDashboardSummary.js";
import CommonError from "../../../../src/errors/CommonError.js";

describe("GetDashboardSummary (PERF-10 & PA-04)", () => {
  it("memanggil groupDocumentSignerRepository.findPendingByUser dengan limit 5", async () => {
    const dashboardRepository = {
      countAllStatuses: jest.fn().mockResolvedValue({ draft: 1, pending: 2, finalizing: 0, completed: 3 }),
      findPendingSignatures: jest.fn().mockResolvedValue([]),
      findActionRequiredDocuments: jest.fn().mockResolvedValue([]),
      findPendingPackageSignatures: jest.fn().mockResolvedValue([]),
      findRecentUpdatedDocuments: jest.fn().mockResolvedValue([]),
      findRecentSignatures: jest.fn().mockResolvedValue([]),
      findRecentGroupSignatures: jest.fn().mockResolvedValue([]),
      findRecentPackageSignatures: jest.fn().mockResolvedValue([]),
    };
    const groupDocumentSignerRepository = {
      findPendingByUser: jest.fn().mockResolvedValue([
        {
          id: "req-1",
          document: {
            id: "doc-1",
            title: "Dokumen Grup",
            updatedAt: new Date("2026-12-17T08:00:00Z"),
            groupId: 7,
            group: { id: 7, name: "Tim Legal" },
          },
        },
      ]),
    };

    const useCase = new GetDashboardSummary(dashboardRepository, groupDocumentSignerRepository);
    const result = await useCase.execute("user-1");

    expect(groupDocumentSignerRepository.findPendingByUser).toHaveBeenCalledWith("user-1", 5);
    expect(result.counts).toEqual({ waiting: 1, process: 2, completed: 3 });
    expect(result.actions).toHaveLength(1);
    expect(result.partial).toBeUndefined();
    expect(result.actions[0]).toEqual(
      expect.objectContaining({
        id: "doc-1",
        type: "group",
        groupId: 7,
        status: "NEED_YOUR_SIGNATURE",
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
      findRecentGroupSignatures: jest.fn().mockResolvedValue([]),
      findRecentPackageSignatures: jest.fn().mockResolvedValue([]),
    };

    const useCase = new GetDashboardSummary(dashboardRepository, null);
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
      findRecentGroupSignatures: jest.fn().mockResolvedValue([]),
      findRecentPackageSignatures: jest.fn().mockResolvedValue([]),
    };

    const useCase = new GetDashboardSummary(dashboardRepository, null);
    await expect(useCase.execute("user-1")).rejects.toThrow(CommonError);
  });
});
