import { cacheAside } from "../../../lib/cache.js";
import CommonError from "../../../errors/CommonError.js";

const HISTORY_CACHE_TTL_SECONDS = 60;
const LEGACY_MAX_ROWS = Math.min(200, Math.max(1, Number(process.env.HISTORY_LEGACY_MAX_ROWS) || 200));
const historyCacheKey = (userId, page = null, limit = null) =>
  page !== null && limit !== null
    ? `history:user:${userId}:p${page}:l${limit}`
    : `history:user:${userId}`;

export default class GetUserSigningHistory {
  constructor(historyRepository) {
    if (!historyRepository) {
      throw CommonError.InternalServerError("GetUserSigningHistory: historyRepository harus disediakan.");
    }
    this.historyRepository = historyRepository;
  }

  async execute(userId, { page, limit } = {}) {
    const isPaginated = page !== undefined || limit !== undefined;
    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));

    // Jalur cepat SQL UNION ALL + LIMIT/OFFSET (PERF-05)
    if (typeof this.historyRepository.findAllSigningHistoryPaginated === "function") {
      if (!isPaginated) {
        const legacyResult = await cacheAside(
          historyCacheKey(userId, 1, LEGACY_MAX_ROWS),
          () => this.historyRepository.findAllSigningHistoryPaginated(userId, { page: 1, limit: LEGACY_MAX_ROWS }),
          HISTORY_CACHE_TTL_SECONDS,
        );
        return legacyResult.data || [];
      }

      const result = await cacheAside(
        historyCacheKey(userId, safePage, safeLimit),
        () => this.historyRepository.findAllSigningHistoryPaginated(userId, { page: safePage, limit: safeLimit }),
        HISTORY_CACHE_TTL_SECONDS,
      );

      const total = Number(result?.total) || 0;
      return {
        data: result?.data || [],
        meta: {
          total,
          page: safePage,
          limit: safeLimit,
          totalPages: Math.ceil(total / safeLimit),
        },
      };
    }

    // Fallback untuk mock repository lama yang hanya menyediakan 3 query terpisah
    const allHistory = await cacheAside(
      historyCacheKey(userId),
      () => this._buildSortedHistory(userId),
      HISTORY_CACHE_TTL_SECONDS,
    );

    if (!isPaginated) {
      return allHistory;
    }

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
