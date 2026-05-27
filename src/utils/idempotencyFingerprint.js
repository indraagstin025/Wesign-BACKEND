// File: utils/idempotencyFingerprint.js
//
// Helper untuk membentuk `payload_fingerprint` (stable, per-target hash).
//
// Tujuan: mencegah satu Idempotency-Key dipakai untuk submit signing
// dengan target yang berbeda (mis. user pencet "sign" lalu navigate ke
// dokumen lain dan reuse key yang sama). Repository menolak dengan
// 409 Conflict bila `(userId, idempotencyKey)` sudah ada tapi
// fingerprint berbeda.
//
// Algoritma:
//   1. Pilih kolom kunci minimum per tipe job:
//        personal       : { type, documentId, documentVersionId, signatureCount }
//        group_finalize : { type, groupId, documentId, documentVersionId, auditTrailMode }
//        package        : { type, packageId, items: [{ packageDocumentId, documentId, documentVersionId, signatureCount }] }
//   2. Stable JSON (sort keys recursive, preserve array order).
//   3. SHA-256 hex.
//
// Field signature image URL atau koordinat sengaja TIDAK ikut karena
// canonical hash itu sudah dipakai frontend untuk membentuk
// idempotencyKey sendiri (lihat dokumen design Phase 4). Fingerprint
// di backend cukup untuk guard target/scope; key dari frontend sudah
// guard payload detail.

import crypto from "crypto";

const stableStringify = (value) => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
    .join(",")}}`;
};

const sha256Hex = (input) =>
  crypto.createHash("sha256").update(String(input)).digest("hex");

/**
 * @param {object} args
 * @param {"personal"|"group_finalize"|"package"} args.type
 * @param {object} args.payload - Payload yang akan disimpan di SigningJob.
 * @param {object} [args.scope] - Scope tambahan (documentId/groupId/packageId)
 *   yang dipasang langsung di kolom job tetapi juga ikut fingerprint.
 * @returns {string} sha256 hex dari canonical JSON.
 */
export function buildPayloadFingerprint({ type, payload = {}, scope = {} } = {}) {
  const baseScope = {
    type,
    documentId: scope.documentId || null,
    groupId: scope.groupId ?? null,
    packageId: scope.packageId || null,
  };

  let signatureFields;
  if (type === "personal") {
    signatureFields = {
      documentVersionId: payload.documentVersionId || null,
      signatureCount: Array.isArray(payload.signatures) ? payload.signatures.length : 0,
    };
  } else if (type === "group_finalize") {
    signatureFields = {
      documentVersionId: payload.documentVersionId || null,
      auditTrailMode: payload.options?.auditTrailMode || "embedded",
    };
  } else if (type === "package") {
    signatureFields = {
      items: (payload.items || []).map((item) => ({
        packageDocumentId: item.packageDocumentId || null,
        documentId: item.documentId || null,
        documentVersionId: item.documentVersionId || null,
        signatureCount: Array.isArray(item.signatures) ? item.signatures.length : 0,
      })),
    };
  } else {
    signatureFields = {};
  }

  const canonical = stableStringify({ ...baseScope, ...signatureFields });
  return sha256Hex(canonical);
}

export default { buildPayloadFingerprint };
