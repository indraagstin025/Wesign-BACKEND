/**
 * @file networkReliabilityMetrics.js
 * @description Counter ringan untuk observability flow idempotent / ambiguous result.
 *
 * Bagian dari Phase 4 `docs/network-idempotent-finalization-plan.md`:
 * "Tambahkan metrics network reliability - Count idempotency replay/conflict,
 * already-completed guards, dan duplicate prevention."
 *
 * Tujuan:
 * - Hitung berapa kali backend mendeteksi retry pada operasi final yang
 *   sudah completed (`alreadyCompleted` / `duplicatePrevented`).
 * - Hitung berapa kali idempotency-key replay/conflict/in-flight terjadi.
 * - Menyediakan API umum untuk counter tambahan saat endpoint observability
 *   atau report frontend ditambahkan.
 *
 * Modul ini sengaja minimal: counter in-process + log periodik. Saat APM
 * tersedia, increment di sini bisa di-mirror ke metric library tanpa ubah caller.
 */

const counters = new Map();

const safeKey = (value) => {
  if (typeof value === "string" && value.length > 0) return value;
  return "unknown";
};

const isProd = () => process.env.NODE_ENV === "production";

class NetworkReliabilityMetrics {
  /**
   * Increment counter.
   *
   * @param {string} name - Nama metric (mis. `group_finalize.already_completed`)
   * @param {Object<string, string|number>} [tags] - Optional tags untuk logging.
   * @param {number} [delta=1]
   */
  incr(name, tags = {}, delta = 1) {
    const safeName = safeKey(name);
    const current = counters.get(safeName) || 0;
    counters.set(safeName, current + delta);

    if (!isProd()) {
      const tagStr = Object.entries(tags || {})
        .map(([key, value]) => `${key}=${value}`)
        .join(" ");
      console.info(`[metrics] ${safeName} +${delta}${tagStr ? " " + tagStr : ""}`);
    }
  }

  /**
   * Get plain snapshot semua counter.
   *
   * @returns {Object<string, number>}
   */
  snapshot() {
    return Object.fromEntries(counters.entries());
  }

  /**
   * Reset counter (terutama untuk test).
   */
  reset() {
    counters.clear();
  }
}

export const metrics = new NetworkReliabilityMetrics();

export default metrics;
