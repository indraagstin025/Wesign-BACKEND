import CommonError from "../../errors/CommonError.js";
import { invalidate } from "../../lib/cache.js";
import GetUserSigningHistory from "./queries/GetUserSigningHistory.js";

const historyCacheKey = (userId) => `history:user:${userId}`;

export const invalidateUserHistoryCache = async (userId) => {
  if (!userId) return;
  await invalidate(historyCacheKey(userId));
};

export class HistoryUseCases {
  constructor(historyRepository) {
    if (!historyRepository) {
      throw CommonError.InternalServerError("HistoryUseCases: historyRepository harus disediakan.");
    }
    this.getUserSigningHistoryUseCase = new GetUserSigningHistory(historyRepository);
  }

  async getUserSigningHistory(userId, options = {}) {
    return this.getUserSigningHistoryUseCase.execute(userId, options);
  }
}

export default HistoryUseCases;
