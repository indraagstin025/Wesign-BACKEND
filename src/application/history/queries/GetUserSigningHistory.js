import { cacheAside } from "../../../lib/cache.js";
import CommonError from "../../../errors/CommonError.js";

const HISTORY_CACHE_TTL_SECONDS = 60;
const historyCacheKey = (userId) => `history:user:${userId}`;

export default class GetUserSigningHistory {
  constructor(historyRepository) {
    if (!historyRepository) {
      throw CommonError.InternalServerError("GetUserSigningHistory: historyRepository harus disediakan.");
    }
    this.historyRepository = historyRepository;
  }

  async execute(userId, { page, limit } = {}) {
    const allHistory = await cacheAside(
      historyCacheKey(userId),
      () => this._buildSortedHistory(userId),
      HISTORY_CACHE_TTL_SECONDS,
    );

    if (page === undefined && limit === undefined) {
      return allHistory;
    }

    const safePage = Math.max(1, parseInt(page) || 1);
    const safeLimit = Math.min(200, Math.max(1, parseInt(limit) || 50));
    const total = allHistory.length;
    const start = (safePage - 1) * safeLimit;
    const data = allHistory.slice(start, start + safeLimit);

    return {
      data,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }

  async _buildSortedHistory(userId) {
    const [personalSigs, groupSigs, packageSigs] = await Promise.all([
      this.historyRepository.findPersonalSignatures(userId), 
      this.historyRepository.findGroupSignatures(userId), 
      this.historyRepository.findPackageSignatures(userId)
    ]);

    const formattedPersonal = personalSigs.map((sig) => ({
      id: sig.id,
      type: "PERSONAL",
      documentTitle: sig.documentVersion?.document?.title || "Unknown Document",
      signedAt: sig.signedAt,
      ipAddress: sig.ipAddress,
    }));

    const formattedGroup = groupSigs.map((sig) => ({
      id: sig.id,
      type: "GROUP",
      documentTitle: sig.documentVersion?.document?.title || "Unknown Document",
      signedAt: sig.signedAt,
      ipAddress: sig.ipAddress,
    }));

    const formattedPackage = packageSigs.map((sig) => ({
      id: sig.id,
      type: "PACKAGE",
      documentTitle: sig.packageDocument?.docVersion?.document?.title || "Unknown Document",
      signedAt: sig.createdAt,
      ipAddress: sig.ipAddress,
    }));

    const allHistory = [...formattedPersonal, ...formattedGroup, ...formattedPackage];
    allHistory.sort((a, b) => new Date(b.signedAt) - new Date(a.signedAt));

    return allHistory;
  }
}
