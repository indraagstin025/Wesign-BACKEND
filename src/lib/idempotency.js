import crypto from "node:crypto";
import CommonError from "../errors/CommonError.js";
import { getClient } from "./cache.js";
import { metrics } from "./networkReliabilityMetrics.js";

const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const DEFAULT_LOCK_TTL_SECONDS = 5 * 60;
const MAX_KEY_LENGTH = 160;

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

export async function runIdempotentRequest({
  key,
  scope,
  fingerprint,
  handler,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  lockTtlSeconds = DEFAULT_LOCK_TTL_SECONDS,
}) {
  if (!key) {
    return { data: await handler(), replayed: false, enabled: false };
  }

  if (key.length > MAX_KEY_LENGTH) {
    throw CommonError.BadRequest(`Idempotency-Key maksimal ${MAX_KEY_LENGTH} karakter.`);
  }
  if (!scope || !fingerprint) {
    throw CommonError.InternalServerError("Konfigurasi idempotency request tidak lengkap.");
  }

  const client = getClient();
  if (!client?.isReady) {
    return { data: await handler(), replayed: false, enabled: false };
  }

  const keyHash = sha256(`${scope}:${key}`);
  const resultKey = `idem:result:${keyHash}`;
  const lockKey = `idem:lock:${keyHash}`;

  const existingRaw = await client.get(resultKey);
  const existing = parseJSON(existingRaw);
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      metrics.incr("idempotency.conflict", { scope });
      throw CommonError.Conflict("Idempotency-Key sudah pernah dipakai untuk payload yang berbeda.");
    }
    metrics.incr("idempotency.replay", { scope });
    return { data: existing.data, replayed: true, enabled: true };
  }

  const lockValue = JSON.stringify({ fingerprint, startedAt: new Date().toISOString() });
  const lockResult = await client.set(lockKey, lockValue, { NX: true, EX: lockTtlSeconds });

  if (lockResult !== "OK") {
    const activeLock = parseJSON(await client.get(lockKey));
    if (activeLock?.fingerprint && activeLock.fingerprint !== fingerprint) {
      metrics.incr("idempotency.conflict", { scope });
      throw CommonError.Conflict("Idempotency-Key sedang dipakai untuk payload yang berbeda.");
    }
    metrics.incr("idempotency.in_flight", { scope });
    throw CommonError.Conflict("Request dengan Idempotency-Key ini sedang diproses. Coba cek status beberapa saat lagi.");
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
      })
    );
    return { data, replayed: false, enabled: true };
  } catch (err) {
    await client.del(lockKey).catch(() => {});
    throw err;
  } finally {
    await client.del(lockKey).catch(() => {});
  }
}

export const withReplayMarker = (data, replayed) => {
  if (!replayed || data === null || typeof data !== "object" || Array.isArray(data)) {
    return data;
  }
  return { ...data, idempotentReplay: true };
};
