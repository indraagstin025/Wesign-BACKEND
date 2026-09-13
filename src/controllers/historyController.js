import asyncHandler from "../utils/asyncHandler.js";

/**
 * Membuat instance HistoryController dengan dependency injection.
 * @param {import('../application/history/HistoryUseCases.js').HistoryUseCases} historyService
 */
export const createHistoryController = (historyService) => {
  if (!historyService) {
    throw new Error("createHistoryController: 'historyService' tidak disediakan.");
  }

  return {
    /**
     * @description Mengambil riwayat aktivitas tanda tangan user
     * Proses:
     * 1. Ambil userId dari middleware authentication
     * 2. Query database untuk semua aktivitas tanda tangan:
     *    - Personal signing (single document)
     *    - Group signing (group documents)
     *    - Package signing (package documents)
     * 3. Aggregate data dari multiple sources
     * 4. Sort berdasarkan timestamp (terbaru first)
     * 5. [BE-20] Optional pagination via ?page=X&limit=Y
     * @route GET /api/history?page=1&limit=50
     * @access Private - Require cookie authentication
     * @security cookieAuth: []
     * @returns {200} Riwayat aktivitas tanda tangan user
     * @error {401} User tidak authenticated
     * @error {500} Server error
     */
    getMyHistory: asyncHandler(async (req, res) => {
      const userId = req.user?.id;

      // [BE-20] Forward optional pagination ke service. Kalau frontend tidak
      // pass query, service kembali ke mode lama (return array tanpa meta).
      const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
      const result = hasPagination
        ? await historyService.getUserSigningHistory(userId, {
            page: req.query.page,
            limit: req.query.limit,
          })
        : await historyService.getUserSigningHistory(userId);

      // Mode lama (no pagination): return array langsung
      // Mode baru: return object { data, meta }
      if (Array.isArray(result)) {
        return res.status(200).json({
          status: "success",
          data: result,
        });
      }

      return res.status(200).json({
        status: "success",
        data: result.data,
        meta: result.meta,
      });
    }),
  };
};
