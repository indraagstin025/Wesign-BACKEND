/**
 * @file constants.js
 * @description Nilai-nilai konfigurasi sistem (limit, ukuran file, dll) yang terpusat.
 * [BYPASS MODE] Semua limit diatur sangat tinggi untuk pengembangan.
 */

export const DOCUMENT_LIMITS = {
  // Ukuran file maksimal (dalam bytes) - 1GB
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
  PACKAGE_ITEM: "PackageItem",
};
