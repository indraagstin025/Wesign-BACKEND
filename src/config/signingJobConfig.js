// File: config/signingJobConfig.js
//
// Helper kecil untuk feature flag SIGNING_JOB_ENABLED. Service personal /
// package / group_finalize menggunakan ini di Phase 4 untuk memilih
// dual-path:
//
//   - false (default): flow lama sync signing (PDFService.generateSignedPdf
//     langsung dari request path).
//   - true           : enqueue SigningJob ke worker, return { jobId, status }.
//
// Di-isolasi di module sendiri supaya gampang di-mock saat test, dan supaya
// tidak ada repetisi `process.env.SIGNING_JOB_ENABLED === "true"` di banyak
// tempat.

const TRUTHY = new Set(["1", "true", "TRUE", "yes", "YES", "on", "ON"]);

/**
 * @returns {boolean} true bila feature flag aktif.
 */
export function isSigningJobEnabled() {
  const raw = process.env.SIGNING_JOB_ENABLED;
  if (!raw) return false;
  return TRUTHY.has(String(raw).trim());
}

export default { isSigningJobEnabled };
