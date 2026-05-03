/**
 * @file constants.js
 * @description Nilai-nilai konfigurasi sistem (limit, ukuran file, dll) yang terpusat.
 * [BYPASS MODE] Semua limit diatur sangat tinggi untuk pengembangan.
 */

export const DOCUMENT_LIMITS = {
  // [FIX #53] Single source of truth untuk batas ukuran file.
  // Sebelumnya ada `MAX_FILE_SIZE_FREE` & `MAX_FILE_SIZE_PREMIUM` yang
  // identik (dead code premium). Karena fitur premium belum/akan tidak
  // diimplementasi, gunakan `MAX_FILE_SIZE` sebagai limit utama.
  // `_FREE`/`_PREMIUM` tetap di-expose sebagai alias agar `userService`
  // dan dashboard tidak break.
  MAX_FILE_SIZE: 1024 * 1024 * 1024,            // 1 GB (Bypass Mode)

  // Aliases — tetap diexpose untuk back-compat di `userService.getUserLimits`.
  MAX_FILE_SIZE_FREE: 1024 * 1024 * 1024,
  MAX_FILE_SIZE_PREMIUM: 1024 * 1024 * 1024,

  // Batas revisi/versi dokumen
  MAX_VERSION_LIMIT_FREE: 99999,
  MAX_VERSION_LIMIT_PREMIUM: 99999,

  // Batas jumlah dokumen per paket (Package)
  MAX_PACKAGE_DOCUMENTS_FREE: 99999,
  MAX_PACKAGE_DOCUMENTS_PREMIUM: 99999,
};

export const USER_QUOTAS = {
  // Batas pembuatan grup sendiri (Owned Groups)
  MAX_OWNED_GROUPS_FREE: 99999,
  MAX_OWNED_GROUPS_PREMIUM: 99999,

  // Batas anggota per grup
  MAX_MEMBERS_PER_GROUP_FREE: 99999,
  MAX_MEMBERS_PER_GROUP_PREMIUM: 99999,

  // Batas dokumen per grup
  MAX_DOCS_PER_GROUP_FREE: 99999,
  MAX_DOCS_PER_GROUP_PREMIUM: 99999,

  // Batas dokumen personal (Total berkas di Vault)
  MAX_PERSONAL_DOCS_FREE: 99999,
  MAX_PERSONAL_DOCS_PREMIUM: 99999,
};

export const DOCUMENT_STATUS = {
  PENDING: "pending",
  COMPLETED: "completed",
  DRAFT: "draft",
};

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
 * Sengaja TIDAK termasuk `PackageItem` — itu internal flag untuk dokumen di
 * dalam paket; user yang me-set ini akan "menyembunyikan" dokumennya sendiri
 * dari `findAllByUserId` yang memfilter `type: { not: 'PackageItem' }`.
 *
 * Saat menambahkan tipe baru, pastikan dropdown di frontend
 * (`UploadDocModal.jsx` & `EditDocModal.jsx`) ikut diperbarui agar opsi
 * konsisten antara create & update flow.
 */
export const USER_ALLOWED_DOCUMENT_TYPES = Object.freeze([
  DOCUMENT_TYPES.GENERAL,
  DOCUMENT_TYPES.GROUP,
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
 * [FIX #62] Mode akses file dokumen (download vs view inline).
 * Sebelumnya "download" ditulis sebagai magic string di beberapa controller.
 */
export const DOCUMENT_FILE_MODE = Object.freeze({
  DOWNLOAD: "download",
  VIEW: "view",
});

/**
 * [FIX #58] Default & batas paginasi dokumen — dipakai oleh controller
 * `getAllDocuments` agar input liar (negative, NaN, terlalu besar) tidak
 * lolos ke service/DB.
 */
export const DOCUMENT_PAGINATION = Object.freeze({
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 10,
  MAX_LIMIT: 100,
});
