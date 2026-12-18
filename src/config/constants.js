/**
 * @file constants.js
 * @description Nilai-nilai konfigurasi sistem (limit, ukuran file, dll) yang terpusat.
 */

const MB = 1024 * 1024;

export const DOCUMENT_LIMITS = {
  // ── Limit untuk dokumen tunggal (Personal & Group) ─────────────────
  MAX_FILE_SIZE: 10 * MB,
  PERSONAL_MAX_FILE_SIZE: 10 * MB,
  GROUP_MAX_FILE_SIZE: 10 * MB,

  // ── Limit untuk Package Signing ────────────────────────────────────
  // Requirement bisnis: 1 paket = maks 5 dokumen, tiap dokumen maks 10 MB.
  // Total maksimum per request = 5 × 10 MB = 50 MB.
  //
  // [BUG-33 FIX] Sebelumnya PACKAGE_MAX_FILE_SIZE = 50 MB, yaitu 5×
  // requirement. User bisa upload file 50 MB (mis. via presigned URL)
  // padahal harusnya maks 10 MB. Sudah dikoreksi.
  PACKAGE_MAX_FILE_SIZE: 10 * MB,

  // [BUG-27 FIX] Sebelumnya MAX_PACKAGE_DOCUMENTS = 50, inkonsisten dengan
  // Multer yang hardcode `array("documentFiles", 5)`. Akibatnya:
  //   - Multipart `/upload` → max 5 (dari Multer)
  //   - Presigned `/presigned-urls` + `/confirm-upload` → max 50 (dari sini)
  //   → Client bisa bypass limit 5 dengan pakai presigned path.
  //
  // Sekarang disamakan = 5, sesuai requirement bisnis "maks 5 dokumen/paket".
  MAX_PACKAGE_DOCUMENTS: 5,

  MAX_VERSION_LIMIT: 20,
};

export const USER_QUOTAS = {
  MAX_OWNED_GROUPS: 10,

  MAX_MEMBERS_PER_GROUP: 25,

  MAX_DOCS_PER_GROUP: 100,

  MAX_PERSONAL_DOCS: 200,
};

/**
 * Batas avatar profil. Nilai ini sengaja dipisahkan dari limit dokumen:
 * avatar adalah gambar kecil, bukan berkas 10 MB.
 */
export const AVATAR_LIMITS = Object.freeze({
  MAX_FILE_SIZE: 2 * MB,
  MAX_INPUT_DIMENSION: 8192,
  OUTPUT_DIMENSION: 512,
  OUTPUT_QUALITY: 85,
  MAX_PICTURES: 10,
  MAX_TOUR_KEYS: 30,
  HISTORY_DEFAULT_LIMIT: 20,
  HISTORY_MAX_LIMIT: 50,
});

export const DOCUMENT_STATUS = {
  PENDING: "pending",
  FINALIZING: "finalizing",
  COMPLETED: "completed",
  DRAFT: "draft",
  ARCHIVED: "archived",
  REJECTED: "rejected",
  EXPIRED: "expired",
};

export const SIGNATURE_STATUS = Object.freeze({
  DRAFT: "DRAFT",
  PENDING: "PENDING",
  SIGNED: "SIGNED",
  REJECTED: "REJECTED",
});

export const AUDIT_TARGET_TYPE = Object.freeze({
  USER: "USER",
  DOCUMENT: "DOCUMENT",
  DOCUMENT_VERSION: "DOCUMENT_VERSION",
  SIGNATURE: "SIGNATURE",
  PACKAGE: "PACKAGE",
  GROUP: "GROUP",
});

export function normalizeSignatureStatus(status) {
  if (!status) return SIGNATURE_STATUS.DRAFT;
  const s = String(status).toUpperCase();
  if (s === "FINAL") return SIGNATURE_STATUS.SIGNED;
  if (Object.values(SIGNATURE_STATUS).includes(s)) return s;
  return SIGNATURE_STATUS.DRAFT;
}

export const DOCUMENT_TYPES = {
  GENERAL: "General",
  GROUP: "Group",
  CONTRACT: "Contract",
  INVOICE: "Invoice",
  CERTIFICATE: "Certificate",
  PACKAGE_ITEM: "PackageItem",
};

/**
 * Whitelist tipe dokumen yang boleh di-set user via API publik.
 *
 * Sengaja TIDAK termasuk:
 * - `Group` — itu khusus untuk dokumen yang diupload di dalam grup
 * - `PackageItem` — itu internal flag untuk dokumen dalam paket; user yang
 *   me-set ini akan "menyembunyikan" dokumennya sendiri dari `findAllByUserId`
 *   yang memfilter `type: { not: 'PackageItem' }`.
 *
 * Frontend dapat membaca daftar ini lewat `GET /api/documents/types`.
 */
export const USER_ALLOWED_DOCUMENT_TYPES = Object.freeze([
  DOCUMENT_TYPES.GENERAL,
  DOCUMENT_TYPES.CONTRACT,
  DOCUMENT_TYPES.INVOICE,
  DOCUMENT_TYPES.CERTIFICATE,
]);

/**
 * TTL (detik) untuk signed URL view/download dokumen.
 * Dipakai di `documentService.getDocumentFileUrl`/`getVersionFileUrl`.
 */
export const SIGNED_URL_TTL_SECONDS = 60;

/**
 * Mode akses file dokumen (download vs view inline).
 */
export const DOCUMENT_FILE_MODE = Object.freeze({
  DOWNLOAD: "download",
  VIEW: "view",
});

/**
 * Default & batas paginasi dokumen — dipakai oleh controller
 * `getAllDocuments` agar input liar (negative, NaN, terlalu besar) tidak
 * lolos ke service/DB.
 */
export const DOCUMENT_PAGINATION = Object.freeze({
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 10,
  MAX_LIMIT: 100,
});
