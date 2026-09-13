import CommonError from "../../errors/CommonError.js";
import { cacheAside, invalidate } from "../../lib/cache.js";
import GetDashboardSummary from "./queries/GetDashboardSummary.js";

const DASHBOARD_CACHE_TTL_SECONDS = 60;
const dashboardCacheKey = (userId) => `dashboard:summary:${userId}`;

export const invalidateDashboardCache = async (userId) => {
  if (!userId) return;
  await invalidate(dashboardCacheKey(userId));
};

export class DashboardUseCases {
  constructor(dashboardRepository, groupDocumentSignerRepository) {
    if (!dashboardRepository) {
      throw CommonError.InternalServerError("DashboardUseCases: dashboardRepository harus disediakan.");
    }

    this.getDashboardSummaryUseCase = new GetDashboardSummary(dashboardRepository, groupDocumentSignerRepository);
  }

  async getDashboardSummary(userId) {
    if (!userId) {
      throw CommonError.BadRequest("User ID tidak valid atau tidak ditemukan.");
    }

    return cacheAside(
      dashboardCacheKey(userId),
      () => this.getDashboardSummaryUseCase.execute(userId),
      DASHBOARD_CACHE_TTL_SECONDS,
    );
  }
}

export default DashboardUseCases;
