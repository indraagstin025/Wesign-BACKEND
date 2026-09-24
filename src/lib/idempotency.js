import crypto from "node:crypto";
import CommonError from "../errors/CommonError.js";
import { getClient } from "./cache.js";
import { metrics } from "./networkReliabilityMetrics.js";

const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const DEFAULT_LOCK_TTL_SECONDS = 5 * 60;

/**
 * [BUG-29 FIX] Single source of truth untuk limit panjang Idempotency-Key.
 *
 * Sebelumnya nilai ini duplikat:
 *   - middleware/requireIdempotencyKey.js → 200
 *   - lib/idempotency.js (di sini)         → 160
 *
 * Akibatnya key dengan panjang 161–200 char lolos middleware tapi ditolak
 * di lib → error 400 datang dari layer yang salah, pesan membingungkan.
 *
 * Nilai 160 dipilih sebagai canonical karena ini adalah batas yang benar-
 * benar di-enforce (lib adalah layer yang menyimpan ke Redis). Middleware
 * meng-import nilai ini supaya konsisten.
 */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 160;

const sha256 = (value) =>
  crypto.createHash("sha256").update(String(value)).digest("hex");

const stableStringify = (value) => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  return `{${Object.keys(value)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
    .join(",")}}`;
};

const parseJSON = (raw, fallback = null) => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
};

export const getIdempotencyKey = (req) => {
  const key = req.get?.("Idempotency-Key") || req.get?.("X-Idempotency-Key");
  return typeof key === "string" && key.trim() ? key.trim() : null;
};

export const hashBuffer = (buffer) =>
  crypto.createHash("sha256").update(buffer || Buffer.alloc(0)).digest("hex");

export const hashIdempotencyPayload = (payload) => sha256(stableStringify(payload));

/**
 * Menjalankan handler dengan proteksi idempotency berbasis Redis.
 *
 * @param {object} params
 * @param {string|null} params.key              - Nilai Idempotency-Key dari header.
 * @param {string} params.scope                 - Namespace logis (mis. `packages:upload:{userId}`).
 * @param {string} params.fingerprint           - Hash payload untuk deteksi key reuse.
 * @param {Function} params.handler             - Async function yang dieksekusi.
 * @param {number} [params.ttlSeconds]          - TTL hasil (default 24 jam).
 * @param {number} [params.lockTtlSeconds]      - TTL lock in-flight (default 5 menit).
 * @param {boolean} [params.failClosed=false]   - [BUG-30 FIX] Behavior saat Redis tidak ready:
 *   - false (default): fail-open — handler tetap dijalankan tanpa proteksi.
 *     Cocok untuk endpoint non-kritis (read-heavy, idempotent-by-nature).
 *   - true: fail-closed — throw error 500. Cocok untuk endpoint kritis
 *     (signing, payment, confirm-upload) di mana duplicate lebih mahal
 *     daripada downtime sementara.
 *
 * @returns {Promise<{data: any, replayed: boolean, enabled: boolean}>}
 */
export async function runIdempotentRequest({
  key,
  scope,
  fingerprint,
  handler,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  lockTtlSeconds = DEFAULT_LOCK_TTL_SECONDS,
  failClosed = false,
}) {
  // Tanpa key → langsung jalankan handler tanpa proteksi. Client yang tidak
  // mengirim header memang tidak mengharapkan idempotency.
  if (!key) {
    return { data: await handler(), replayed: false, enabled: false };
  }

  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw CommonError.BadRequest(
      `Idempotency-Key maksimal ${MAX_IDEMPOTENCY_KEY_LENGTH} karakter.`,
    );
  }
  if (!scope || !fingerprint) {
    throw CommonError.InternalServerError("Konfigurasi idempotency request tidak lengkap.");
  }

  const client = getClient();

  // ── [BUG-30 FIX] Redis tidak ready ───────────────────────────────
  // Sebelumnya: SELALU fail-open, artinya saat Redis down proteksi
  // idempotency hilang total → retry bisa menghasilkan duplicate.
  //
  // Sekarang: caller bisa pilih fail-closed lewat parameter.
  if (!client?.isReady) {
    if (failClosed) {
      metrics.incr("idempotency.redis_unavailable.fail_closed", { scope });
      // Catatan: kalau CommonError.ServiceUnavailable tersedia, ganti ke itu
      // untuk status 503 yang lebih semantik.
      throw CommonError.InternalServerError(
        "Sistem sedang tidak dapat memproses permintaan Anda saat ini. Silakan coba beberapa saat lagi.",
      );
    }
    metrics.incr("idempotency.redis_unavailable.fail_open", { scope });
    return { data: await handler(), replayed: false, enabled: false };
  }

  const keyHash = sha256(`${scope}:${key}`);
  const resultKey = `idem:result:${keyHash}`;
  const lockKey = `idem:lock:${keyHash}`;

  // Cek hasil yang sudah tersimpan.
  const existingRaw = await client.get(resultKey);
  const existing = parseJSON(existingRaw);
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      metrics.incr("idempotency.conflict", { scope });
      throw CommonError.Conflict(
        "Idempotency-Key sudah pernah dipakai untuk payload yang berbeda.",
      );
    }
    metrics.incr("idempotency.replay", { scope });
    return { data: existing.data, replayed: true, enabled: true };
  }

  // Ambil lock untuk mencegah eksekusi paralel dengan key sama.
  const lockValue = JSON.stringify({
    fingerprint,
    startedAt: new Date().toISOString(),
  });
  const lockResult = await client.set(lockKey, lockValue, {
    NX: true,
    EX: lockTtlSeconds,
  });

  if (lockResult !== "OK") {
    // Lock dipegang request lain yang sedang berjalan.
    const activeLock = parseJSON(await client.get(lockKey));
    if (activeLock?.fingerprint && activeLock.fingerprint !== fingerprint) {
      metrics.incr("idempotency.conflict", { scope });
      throw CommonError.Conflict(
        "Idempotency-Key sedang dipakai untuk payload yang berbeda.",
      );
    }
    metrics.incr("idempotency.in_flight", { scope });
    throw CommonError.Conflict(
      "Request dengan Idempotency-Key ini sedang diproses. Coba cek status beberapa saat lagi.",
    );
  }

  try {
    const data = await handler();
    await client.setEx(
      resultKey,
      ttlSeconds,
      JSON.stringify({
        fingerprint,
        data,
        completedAt: new Date().toISOString(),
      }),
    );
    return { data, replayed: false, enabled: true };
  } catch (err) {
    // Handler gagal → lepas lock supaya request berikutnya bisa retry.
    await client.del(lockKey).catch(() => {});
    throw err;
  } finally {
    // Selalu lepas lock. Untuk kasus sukses, ini idempoten (del key yang
    // sudah tidak ada = no-op).
    await client.del(lockKey).catch(() => {});
  }
}

export const withReplayMarker = (data, replayed) => {
  if (
    !replayed ||
    data === null ||
    typeof data !== "object" ||
    Array.isArray(data)
  ) {
    return data;
  }
  return { ...data, idempotentReplay: true };
};