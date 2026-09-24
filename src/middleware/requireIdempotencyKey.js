// File: middleware/requireIdempotencyKey.js
//
// Per Phase 4 design doc: endpoint bisnis final signing
// (personal/package/group_finalize) WAJIB menyertakan header
// Idempotency-Key (atau X-Idempotency-Key) ketika job mode aktif.
//
// Middleware ini mendukung dua mode:
//   - Strict (default export): selalu wajibkan header. Cocok untuk
//     endpoint baru yang memang job-only.
//   - Conditional (factory `requireIdempotencyKeyWhen(predicate)`):
//     header hanya diwajibkan saat predicate(req) === true. Saat
//     SIGNING_JOB_ENABLED=false, predicate balik false sehingga client
//     lama yang belum kirim header tetap bisa pakai sync flow tanpa
//     400. Header tetap di-parse jika ada.
//
// Validasi ringan: panjang max & hanya ASCII printable (cegah
// header rusak / injection ke storage backend). Hasil simpan ke
// `req.idempotencyKey` agar controller tidak perlu re-parse.

import CommonError from "../errors/CommonError.js";
import { isSigningJobEnabled } from "../config/signingJobConfig.js";
// [BUG-29 FIX] Import constant dari lib supaya hanya ada 1 source of truth.
// Sebelumnya middleware punya limit 200, sedangkan lib punya 160 → mismatch
// yang membingungkan. Sekarang middleware & lib sama-sama enforce 160.
import { MAX_IDEMPOTENCY_KEY_LENGTH } from "../lib/idempotency.js";

const PRINTABLE_ASCII_RE = /^[\x21-\x7e]+$/;

/**
 * Parse header tanpa melempar error. Return string atau null.
 */
function readKey(req) {
  const raw =
    req.get?.("Idempotency-Key") || req.get?.("X-Idempotency-Key");
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed || null;
}

/**
 * Validasi format key dan throw 400 kalau tidak valid.
 */
function assertKeyFormat(key) {
  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw CommonError.BadRequest(
      `Idempotency-Key maksimal ${MAX_IDEMPOTENCY_KEY_LENGTH} karakter.`,
    );
  }
  if (!PRINTABLE_ASCII_RE.test(key)) {
    throw CommonError.BadRequest(
      "Idempotency-Key hanya boleh berisi karakter ASCII printable (tanpa spasi).",
    );
  }
}

/**
 * Conditional middleware factory.
 *
 * @param {(req: import('express').Request) => boolean} predicate
 *   Saat predicate balik true, header WAJIB ada. Saat false, header
 *   opsional (tetap di-parse + di-validasi format jika ada).
 */
export function requireIdempotencyKeyWhen(predicate) {
  return (req, _res, next) => {
    const key = readKey(req);
    if (key) {
      assertKeyFormat(key);
      req.idempotencyKey = key;
    } else if (predicate?.(req)) {
      throw CommonError.BadRequest(
        "Header 'Idempotency-Key' wajib diisi untuk submit final signing.",
      );
    }
    next();
  };
}

/**
 * Middleware default untuk Phase 4 final signing endpoints
 * (personal/package/group_finalize). Wajib mengisi header HANYA bila
 * SIGNING_JOB_ENABLED=true. Sync legacy flow tetap menerima request
 * tanpa header dan parse opsional saat header ada.
 */
const requireIdempotencyKeyForSigningJob = requireIdempotencyKeyWhen(() =>
  isSigningJobEnabled(),
);

export default requireIdempotencyKeyForSigningJob;