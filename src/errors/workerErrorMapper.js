// File: errors/workerErrorMapper.js
//
// Klasifikasi error yang dilempar dari worker thread menjadi:
//   - errorCode  : enum stabil yang diekspos ke frontend
//   - transient  : true bila boleh retry otomatis (BACKBLAZE_TIMEOUT,
//                  WORKER_CRASH, DATABASE_TIMEOUT, ...). false untuk
//                  permanent error (PDF_ENCRYPTED, PDF_INVALID, ...).
//   - errorMessage: ringkasan untuk log/UI.
//
// Pattern matching by:
//   - err.code      : sudah diisi worker (`WORKER_TIMEOUT`, `WORKER_CRASH`)
//                     atau BaseError (`ENCRYPTED_FILE_NOT_ALLOWED`, dll).
//   - err.name/.message : fallback heuristik untuk error library
//                     (Backblaze SDK, Prisma, dll).

const RETRYABLE_CODES = new Set([
  "WORKER_TIMEOUT",
  "WORKER_CRASH",
  "BACKBLAZE_TIMEOUT",
  "BACKBLAZE_DNS_ERROR",
  "DATABASE_TIMEOUT",
]);

const PERMANENT_CODES_BY_BASE_ERROR = new Map([
  ["ENCRYPTED_FILE_NOT_ALLOWED", "PDF_ENCRYPTED"],
  ["DOCUMENT_NOT_FOUND", "DOCUMENT_NOT_FOUND"],
  ["VERSION_FOR_SIGNATURE_NOT_FOUND", "DOCUMENT_NOT_FOUND"],
  ["MISSING_SIGNATURE_DATA", "SIGNATURE_CONFIG_MISSING"],
  ["DOCUMENT_REVISION_LIMIT_REACHED", "REVISION_LIMIT_REACHED"],
  ["UNAUTHORIZED_DOCUMENT_ACCESS", "UNAUTHORIZED"],
  ["UNAUTHORIZED_SIGNATURE_ACCESS", "UNAUTHORIZED"],
  ["DOCUMENT_FORBIDDEN", "UNAUTHORIZED"],
  ["PACKAGE_ALL_ITEMS_FAILED", "PACKAGE_ALL_ITEMS_FAILED"],
]);

/**
 * @param {Error|object|null} err
 * @returns {{ errorCode: string, errorMessage: string, transient: boolean }}
 */
export function mapWorkerError(err) {
  const fallback = {
    errorCode: "UNKNOWN_ERROR",
    errorMessage: "Terjadi kesalahan internal pada sistem saat memproses dokumen.",
    transient: false,
  };

  if (!err) return fallback;

  const code = err.code || null;
  const name = err.name || "";
  const message = (err.message || "").toLowerCase();

  // 1. Codes from worker thread / pool plumbing.
  if (code && RETRYABLE_CODES.has(code)) {
    return { errorCode: code, errorMessage: err.message || code, transient: true };
  }

  // 2. Codes from project's BaseError-derived classes.
  if (code && PERMANENT_CODES_BY_BASE_ERROR.has(code)) {
    return {
      errorCode: PERMANENT_CODES_BY_BASE_ERROR.get(code),
      errorMessage: err.message || code,
      transient: false,
    };
  }

  // 3. Heuristics for transient errors (network, DNS, timeout) without explicit code.
  if (name === "AbortError" || /timeout/.test(message)) {
    return {
      errorCode: "BACKBLAZE_TIMEOUT",
      errorMessage: err.message || "Operation timed out.",
      transient: true,
    };
  }
  if (/(getaddrinfo|enotfound|eai_again)/.test(message)) {
    return {
      errorCode: "BACKBLAZE_DNS_ERROR",
      errorMessage: err.message,
      transient: true,
    };
  }
  if (/(econnreset|econnrefused|ehostunreach|network)/.test(message)) {
    return {
      errorCode: "BACKBLAZE_TIMEOUT",
      errorMessage: err.message,
      transient: true,
    };
  }

  // 4. Prisma transient errors (lost connection, unable to start tx, etc).
  if (code === "P1001" || code === "P1008" || code === "P1017") {
    return {
      errorCode: "DATABASE_TIMEOUT",
      errorMessage: err.message,
      transient: true,
    };
  }

  // 4b. Project-wrapped DB error: CommonError.DatabaseError yields
  //     `code = "DATABASE_ERROR"` after wrapping the original Prisma
  //     error. The original code (P1001/P1008/P1017) and connection
  //     hints survive in the message — match them to detect transient.
  if (
    code === "DATABASE_ERROR" &&
    /(P1001|P1008|P1017|connection|timeout|can't reach|database server|connection pool)/i.test(
      err.message || "",
    )
  ) {
    return {
      errorCode: "DATABASE_TIMEOUT",
      errorMessage: err.message,
      transient: true,
    };
  }

  // 5. Encrypted PDF heuristic for non-BaseError thrown strings.
  if (/encrypted/.test(message)) {
    return {
      errorCode: "PDF_ENCRYPTED",
      errorMessage: err.message,
      transient: false,
    };
  }

  // 6. Invalid PDF heuristic.
  if (/invalid pdf|cannot read pdf|malformed pdf/.test(message)) {
    return {
      errorCode: "PDF_INVALID",
      errorMessage: err.message,
      transient: false,
    };
  }

  // Default: unknown -> permanent (so it does not loop forever).
  return fallback;
}

export default { mapWorkerError };
