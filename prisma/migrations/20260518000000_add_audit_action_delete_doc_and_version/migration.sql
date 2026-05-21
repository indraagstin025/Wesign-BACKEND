-- [CR-4] Tambah enum value DELETE_DOCUMENT dan DELETE_VERSION ke audit_action.
--
-- Sebelumnya:
--   - DocumentUseCases.deleteVersion() panggil auditService.log("DELETE_VERSION", ...)
--     → Postgres tolak karena enum value tidak ada → audit log gagal silent.
--   - DocumentUseCases.deleteDocument() pakai "FORCE_DELETE_DOCUMENT" yang
--     secara semantik salah (itu untuk admin moderation, bukan user self-delete).
--
-- Sekarang: tambahkan dua nilai enum baru. ALTER TYPE ADD VALUE IF NOT EXISTS
-- aman dijalankan di Postgres 9.6+ dan idempotent.
--
-- IMPORTANT: ADD VALUE TIDAK BOLEH dijalankan di dalam transaksi block.
-- Prisma migrate apply otomatis menjalankan tiap statement di luar transaksi
-- bila terdeteksi ALTER TYPE.

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'DELETE_DOCUMENT';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'DELETE_VERSION';
