/**
 * @file networkRetry.js
 * @description [BE-27] Helper retry untuk operasi network yang transient-failure.
 *
 * Sebelumnya pattern retry duplicate di:
 * - `BackblazeFileStorage._withRetry` (~50 LOC)
 * - `SupabaseFileStorage._uploadWithRetry` + `_downloadWithRetry` (~70 LOC)
 *
 * Centralize di sini supaya:
 * - Tweak retry behavior (delay, max attempts) di 1 tempat
 * - Konsisten antar storage adapter
 * - Mudah unit-test (pure function)
 *
 * Tetap pakai linear backoff (1s, 2s, 3s) sesuai pattern lama. Tidak ganti
 * ke exponential supaya tidak ubah perilaku produksi yang sudah running.
 */

/**
 * Default predicate untuk transient network error.
 * Cover: HTTP 5xx (502/503/504), timeout, ECONNRESET, fetch failed,
 * Supabase HTML response (502 Bad Gateway HTML), AWS SDK NetworkingError.
 *
 * @param {Error} err
 * @returns {boolean}
 */
export function isTransientNetworkError(err) {
  if (!err) return false;

  // AWS SDK style: $metadata.httpStatusCode
  const awsStatus = err?.$metadata?.httpStatusCode;
  if (awsStatus && [502, 503, 504].includes(awsStatus)) return true;

  // Generic axios/fetch style: err.status atau err.response.status
  const status = err.status || err.response?.status;
  if (status && [502, 503, 504].includes(status)) return true;

  // AWS SDK error name
  const name = err.name || "";
  if (
    name === "TimeoutError" ||
    name === "AbortError" ||
    name === "NetworkingError" ||
    name === "RequestTimeout"
  ) {
    return true;
  }

  // Generic message check (Node fetch/axios)
  const msg = typeof err.message === "string" ? err.message : "";
  if (
    msg.includes("fetch failed") ||
    msg.includes("ECONNRESET") ||
    msg.includes("ETIMEDOUT") ||
    msg.includes("EAI_AGAIN") ||
    // Supabase: kalau response HTML (502 Bad Gateway) bukan JSON
    msg.includes("<!DOCTYPE") ||
    msg.includes("Unexpected token")
  ) {
    return true;
  }

  return false;
}

/**
 * Wrapper retry generic untuk operasi network.
 *
 * @template T
 * @param {() => Promise<T>} fn - Fungsi async yang akan di-retry
 * @param {object} [options]
 * @param {string} [options.label="operation"] - Label untuk log (mis. "upload", "download")
 * @param {number} [options.maxRetries=3] - Maksimal jumlah attempt total
 * @param {(err: Error) => boolean} [options.isRetryable] - Predicate untuk decide retry vs throw langsung
 * @returns {Promise<T>}
 * @throws {Error} Bila gagal setelah maxRetries atau bila error non-retryable
 */
export async function withNetworkRetry(fn, options = {}) {
  const {
    label = "operation",
    maxRetries = 3,
    isRetryable = isTransientNetworkError,
  } = options;

  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (attempt > 1) {
        console.log(`⚠️ [${label}] Retry attempt ${attempt}/${maxRetries}...`);
      }
      return await fn();
    } catch (err) {
      lastError = err;

      // Bila non-transient atau ini attempt terakhir, throw
      if (!isRetryable(err) || attempt === maxRetries) {
        throw err;
      }

      // Linear backoff: 1s, 2s, 3s, ...
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }

  // Defensive — seharusnya tidak tercapai karena loop sudah throw di atas
  throw lastError;
}
