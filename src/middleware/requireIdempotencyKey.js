// File: middleware/requireIdempotencyKey.js
//
// Per Phase 4 design doc: endpoint bisnis final signing
// (personal/package/group_finalize) WAJIB menyertakan header Idempotency-Key
// (atau X-Idempotency-Key). Repository tetap menerima `null` untuk pemakaian
// internal/generic, tetapi controller harus return 400 bila header tidak
// hadir.
//
// Pemakaian:
//
//   import requireIdempotencyKey from "../middleware/requireIdempotencyKey.js";
//
//   router.post(
//     "/personal",
//     authMiddleware,
//     requireIdempotencyKey,
//     signatureController.addPersonalSignature
//   );
//
// Format yang diterima:
//   - Idempotency-Key: <key>
//   - X-Idempotency-Key: <key>
// Validasi ringan: panjang max 200 char, hanya ASCII printable (cegah header
// rusak / injection ke storage backend).

import CommonError from "../errors/CommonError.js";

const MAX_KEY_LENGTH = 200;
const PRINTABLE_ASCII_RE = /^[\x21-\x7e]+$/;

/**
 * Express middleware. Throws 400 ketika header idempotency tidak ada atau
 * formatnya tidak valid; lolos jika ada.
 */
const requireIdempotencyKey = (req, _res, next) => {
  const raw = req.get?.("Idempotency-Key") || req.get?.("X-Idempotency-Key");
  const key = typeof raw === "string" ? raw.trim() : "";

  if (!key) {
    throw CommonError.BadRequest(
      "Header 'Idempotency-Key' wajib diisi untuk submit final signing.",
    );
  }
  if (key.length > MAX_KEY_LENGTH) {
    throw CommonError.BadRequest(
      `Idempotency-Key maksimal ${MAX_KEY_LENGTH} karakter.`,
    );
  }
  if (!PRINTABLE_ASCII_RE.test(key)) {
    throw CommonError.BadRequest(
      "Idempotency-Key hanya boleh berisi karakter ASCII printable (tanpa spasi).",
    );
  }

  // Simpan agar controller tidak perlu re-parse.
  req.idempotencyKey = key;
  next();
};

export default requireIdempotencyKey;
