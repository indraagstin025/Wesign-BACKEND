/**
 * @file documentConstants.js
 * @description Konstanta spesifik domain dokumen untuk Clean Architecture.
 */

export const DocumentStatus = Object.freeze({
  PENDING: "pending",
  FINALIZING: "finalizing",
  COMPLETED: "completed",
  DRAFT: "draft",
  ARCHIVED: "archived",
  REJECTED: "rejected",
  EXPIRED: "expired",
});

export const AuditAction = Object.freeze({
  SIGN_PERSONAL: "SIGN_DOCUMENT_PERSONAL",
  SIGN_GROUP: "SIGN_DOCUMENT_GROUP",  
  DELETE_DOCUMENT: "DELETE_DOCUMENT",
  HARD_DELETE_DOCUMENT: "HARD_DELETE_DOCUMENT",
  RESTORE_DOCUMENT: "RESTORE_DOCUMENT",
  DELETE_VERSION: "DELETE_VERSION",
  ROLLBACK_VERSION: "ROLLBACK_DOCUMENT_VERSION",
  UPDATE_METADATA: "UPDATE_DOCUMENT_METADATA",
});

export const SignatureMethod = Object.freeze({
  CANVAS: "canvas",
  UPLOAD: "upload",
  TYPE: "type",
});

export const SignatureCategory = Object.freeze({
  SIGNING: "signing",
  INITIAL: "initial",
  APPROVAL: "approval",
  WITNESS: "witness",
});

export const SignatureStatus = Object.freeze({
  DRAFT: "DRAFT",
  SIGNED: "SIGNED",
  FINAL: "final",
  REJECTED: "REJECTED",
  CANCELLED: "CANCELLED", 
});

/**
 * N-07: TTL (dalam detik) yang terpusat untuk cache & signed URL.
 * Menggantikan hardcode seperti `3600` dan `30 * 60` yang tersebar di use case.
 */
export const CacheTTL = Object.freeze({
  DOCS_LIST_SECONDS: 60,
  SIGNED_URL_SECONDS: 3600,
  AUDIT_URL_SECONDS: 1800, 
});

export const GroupCacheTTL = Object.freeze({
  SUMMARY_SECONDS: 3 * 60,
  MEMBERS_SECONDS: 60,
  DOCUMENTS_SECONDS: 45,
  USER_LIST_SECONDS: 60,
});

/**
 * N-07: Prefix cache key untuk dokumen.
 * Terpusat agar konsisten dan mudah di-invalidate via pattern.
 */
export const CacheKeyPrefix = Object.freeze({
  DOCS_LIST: "docs:list",
  SIGNED_URL_AUDIT: "signurl:audit",
});


/**
 * N-07: Consent text yang dipakai di seluruh flow tanda tangan.
 */
export const PERSONAL_SIGN_CONSENT_TEXT =
  "Saya menyetujui dokumen ini secara elektronik dan mengikat secara hukum.";

export const GROUP_SIGN_CONSENT_TEXT =
  "Saya menyetujui dokumen ini secara elektronik dan mengikat secara hukum, serta menyatakan bahwa tanda tangan saya sah untuk dokumen grup ini.";


export const SignerStatus = Object.freeze({
  PENDING: "PENDING",
  SIGNED: "SIGNED",
  REJECTED: "REJECTED",
});

export const GroupRole = Object.freeze({
  ADMIN: "admin_group",
  MEMBER: "member",
  VIEWER: "viewer",
});

export const InvitationStatus = Object.freeze({
  ACTIVE: "active",
  USED: "used",
  EXPIRED: "expired",
});

// Signature method whitelist — sebelumnya duplikat di banyak method
export const SignatureValidMethods = Object.freeze({
  CANVAS: "canvas",
  TYPED: "typed",
  UPLOAD: "upload",
  QRCODE: "qrcode",
  INITIAL: "initial",
  STAMP: "stamp",
  TEXT: "text",
  DATE: "date",
});

export const SIGNATURE_VALID_METHODS_LIST = Object.freeze(
  Object.values(SignatureValidMethods)
);

export default {
  DocumentStatus,
  AuditAction,
  SignatureMethod,
  SignatureCategory,
  SignerStatus, 
  GroupRole,                    // ← TAMBAH
  InvitationStatus,             // ← TAMBAH
  SignatureValidMethods,        // ← TAMBAH
  SIGNATURE_VALID_METHODS_LIST,
  GroupCacheTTL, 
  CacheTTL,
  CacheKeyPrefix,
  PERSONAL_SIGN_CONSENT_TEXT,
  GROUP_SIGN_CONSENT_TEXT,
};