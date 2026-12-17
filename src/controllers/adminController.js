import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";

/**
 * Membuat instance AdminController dengan dependency injection.
 * @param {Object} adminService - Service logika bisnis admin.
 */
export const createAdminController = (adminService) => {
  return {
    /**
     * @description Mengambil daftar semua user di sistem
     * @route GET /api/admin/users
     * @access Admin only
     */
    getAllUsers: asyncHandler(async (req, res) => {
      const page = Math.max(1, Number.parseInt(req.query?.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query?.limit, 10) || 50));
      const search = typeof req.query?.search === "string" ? req.query.search.trim() : null;

      const result = await adminService.getAllUsers({ page, limit, search });
      const users = Array.isArray(result) ? result : (result?.data || []);
      const pagination = Array.isArray(result)
        ? { total: users.length, page: 1, limit: users.length, totalPages: 1 }
        : result?.meta;

      return sendSuccess(res, "Daftar user berhasil diambil.", {
        count: users.length,
        users,
        pagination,
      });
    }),

    /**
     * @description Admin membuat user baru dengan Audit Log
     * @route POST /api/admin/users
     * @access Admin only
     */
    createUser: asyncHandler(async (req, res) => {
      const { email, password, name, isSuperAdmin } = req.body;
      const adminId = req.user.id;

      const newUser = await adminService.createNewUser({ email, password, name, isSuperAdmin }, adminId, req);

      return sendSuccess(res, "User berhasil dibuat oleh admin.", newUser, 201);
    }),

    /**
     * @description Admin mengupdate data user
     * @route PUT /api/admin/users/:userId
     * @access Admin only
     */
    updateUser: asyncHandler(async (req, res) => {
      const { userId } = req.params;
      const adminId = req.user.id;
      const updatedUser = await adminService.updateUser(userId, req.body, adminId, req);

      return sendSuccess(res, "User berhasil diperbaharui.", updatedUser);
    }),

    /**
     * @description Admin menghapus user dengan Audit Log
     * @route DELETE /api/admin/users/:userId
     * @access Admin only
     */
    deleteUser: asyncHandler(async (req, res) => {
      const { userId } = req.params;
      const adminId = req.user.id;

      await adminService.deleteUser(userId, adminId, req);

      return sendSuccess(res, `User dengan ID ${userId} berhasil dihapus`);
    }),

    /**
     * @description Mengambil statistik sistem untuk admin dashboard
     * @route GET /api/admin/stats
     * @access Admin only
     */
    getDashboardSummary: asyncHandler(async (req, res) => {
      const summary = await adminService.getDashboardStats();
      return sendSuccess(res, "Statistik dashboard berhasil diambil.", summary);
    }),

    /**
     * @description Mengambil audit logs sistem dengan pagination
     * @route GET /api/admin/audit-logs
     * @access Admin only
     */
    getAuditLogs: asyncHandler(async (req, res) => {
      const page = Math.max(1, Number.parseInt(req.query?.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query?.limit, 10) || 10));

      const result = await adminService.getAllAuditLogs(page, limit);

      return sendSuccess(res, "Audit logs berhasil diambil.", {
        logs: result.data,
        pagination: result.meta,
      });
    }),

    /**
     * @description Mengambil semua dokumen di sistem untuk moderasi (paginated).
     * @route GET /api/admin/documents?page=1&limit=10&search=&status=
     * @access Admin only
     */
    getAllDocuments: asyncHandler(async (req, res) => {
      const page = Math.max(1, Number.parseInt(req.query?.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query?.limit, 10) || 10));
      // deepcode ignore TypeConfusion: safe string type validation applied
      const search = typeof req.query?.search === "string" ? req.query.search : null;
      // deepcode ignore TypeConfusion: safe string type validation applied
      const status = typeof req.query?.status === "string" ? req.query.status : null;

      const result = await adminService.getAllDocuments({ page, limit, search, status });
      return sendSuccess(res, "Daftar dokumen berhasil diambil.", result);
    }),

    /**
     * @description Admin menghapus dokumen secara paksa untuk content moderation
     * @route DELETE /api/admin/documents/:documentId
     * @access Admin only
     */
    forceDeleteDocument: asyncHandler(async (req, res) => {
      const { documentId } = req.params;
      const { reason } = req.body;
      const adminId = req.user.id;

      await adminService.forceDeleteDocument(adminId, documentId, reason, req);

      return sendSuccess(res, "Dokumen berhasil dihapus secara paksa demi keamanan/moderasi.");
    }),

    /**
     * @description Mengambil semua laporan user.
     * @route GET /api/admin/reports
     * @access Admin only
     */
    getAllReports: asyncHandler(async (req, res) => {
      const page = Number.parseInt(req.query.page, 10) || 1;
      const limit = Number.parseInt(req.query.limit, 10) || 10;
      const status = typeof req.query.status === "string" ? req.query.status : null;

      const result = await adminService.getAllReports(page, limit, status);
      return sendSuccess(res, "Daftar laporan berhasil diambil.", result);
    }),

    /**
     * @description Mengupdate status laporan user.
     * @route PATCH /api/admin/reports/:reportId
     * @access Admin only
     */
    updateReportStatus: asyncHandler(async (req, res) => {
      const { reportId } = req.params;
      const { status } = req.body;
      const adminId = req.user.id;

      const updatedReport = await adminService.updateReportStatus(adminId, reportId, status, req);

      return sendSuccess(res, "Status laporan berhasil diperbarui.", updatedReport);
    }),

    // ── Trash Management (Soft Delete) ────────────────────────────────────

    /**
     * @description Mengambil dokumen yang sudah di-soft-delete (trash).
     * @route GET /api/admin/trash
     * @access Admin only
     */
    getTrash: asyncHandler(async (req, res) => {
      const page = Math.max(1, Number.parseInt(req.query?.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query?.limit, 10) || 10));

      const result = await adminService.getDeletedDocuments({ page, limit });

      return sendSuccess(res, "Daftar dokumen di trash berhasil diambil.", result);
    }),

    /**
     * @description Restore dokumen dari trash.
     * @route POST /api/admin/trash/:documentId/restore
     * @access Admin only
     */
    restoreDocument: asyncHandler(async (req, res) => {
      const { documentId } = req.params;
      const adminId = req.user.id;

      const restored = await adminService.restoreDocument(documentId, adminId, req);

      return sendSuccess(res, "Dokumen berhasil di-restore dari trash.", restored);
    }),

    /**
     * @description Hard delete dokumen secara permanen (tidak bisa di-undo).
     * @route DELETE /api/admin/trash/:documentId/permanent
     * @access Admin only (super admin)
     */
    permanentDelete: asyncHandler(async (req, res) => {
      const { documentId } = req.params;
      const adminId = req.user.id;

      await adminService.permanentDeleteDocument(adminId, documentId, req);

      return sendSuccess(res, "Dokumen berhasil dihapus secara permanen.");
    }),
  };
};
