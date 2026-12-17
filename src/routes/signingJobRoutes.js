// File: routes/signingJobRoutes.js

import express from "express";
import { param } from "express-validator";
import authMiddleware from "../middleware/authMiddleware.js";
import { validate } from "../middleware/validate.js";
import { signingJobMutationRateLimiter } from "../middleware/rateLimitMiddleware.js";

/**
 * @description Routes untuk lifecycle signing job (status, retry, cancel).
 *
 * Submit signing tetap memakai endpoint bisnis existing
 * (`/api/personal-signature/...`, `/api/packages/:id/sign`, finalize group).
 * Endpoint di sini khusus untuk pengelolaan job setelah ter-enqueue.
 *
 * @param {object} signingJobController
 */
export const createSigningJobRoutes = (signingJobController) => {
  const router = express.Router();

  const validateJobId = [
    param("jobId")
      .isUUID()
      .withMessage("Parameter 'jobId' harus berupa UUID."),
    validate,
  ];

  router.get(
    "/:jobId",
    authMiddleware,
    validateJobId,
    signingJobController.getStatus,
  );

  router.post(
    "/:jobId/retry",
    authMiddleware,
    signingJobMutationRateLimiter,
    validateJobId,
    signingJobController.retry,
  );

  router.post(
    "/:jobId/cancel",
    authMiddleware,
    signingJobMutationRateLimiter,
    validateJobId,
    signingJobController.cancel,
  );

  return router;
};

export default createSigningJobRoutes;
