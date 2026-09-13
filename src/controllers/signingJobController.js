// File: controllers/signingJobController.js

import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import CommonError from "../errors/CommonError.js";

/**
 * Membuat instance SigningJobController dengan dependency injection.
 *
 * @param {import("../application/signing-jobs/SigningJobUseCases.js").SigningJobUseCases} signingJobService
 */
export const createSigningJobController = (signingJobService) => {
  if (!signingJobService) {
    throw new Error(
      "createSigningJobController: 'signingJobService' tidak disediakan.",
    );
  }

  const buildAuthContext = (req) => ({
    id: req.user?.id,
    role: req.user?.role || "basic_user",
  });

  return {
    /**
     * @route   GET /api/signing-jobs/:jobId
     * @desc    Ambil status job. Authorization tergantung tipe job.
     * @access  Private
     */
    getStatus: asyncHandler(async (req, res) => {
      const { jobId } = req.params;
      if (!jobId) {
        throw CommonError.BadRequest("Parameter 'jobId' wajib diisi.");
      }
      const data = await signingJobService.getJobStatus(jobId, buildAuthContext(req));
      return sendSuccess(res, "Status signing job berhasil diambil.", data);
    }),

    /**
     * @route   POST /api/signing-jobs/:jobId/retry
     * @desc    Retry manual job `failed`. Hanya pemilik job atau super admin.
     * @access  Private
     */
    retry: asyncHandler(async (req, res) => {
      const { jobId } = req.params;
      if (!jobId) {
        throw CommonError.BadRequest("Parameter 'jobId' wajib diisi.");
      }
      const data = await signingJobService.retryJob(jobId, buildAuthContext(req));
      return sendSuccess(res, "Signing job berhasil di-requeue untuk retry.", data);
    }),

    /**
     * @route   POST /api/signing-jobs/:jobId/cancel
     * @desc    Cancel job `queued`. Job `processing` tidak boleh di-cancel di v1.
     * @access  Private
     */
    cancel: asyncHandler(async (req, res) => {
      const { jobId } = req.params;
      if (!jobId) {
        throw CommonError.BadRequest("Parameter 'jobId' wajib diisi.");
      }
      const data = await signingJobService.cancelJob(jobId, buildAuthContext(req));
      return sendSuccess(res, "Signing job berhasil dibatalkan.", data);
    }),
  };
};

export default createSigningJobController;
