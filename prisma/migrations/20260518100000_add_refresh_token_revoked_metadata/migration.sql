-- [H-10] Tambah `revoked_at` dan `replaced_by_id` ke refresh_tokens.
--
-- Tujuan: grace period untuk rotation token. Saat token A di-rotate ke A2,
-- A.revoked_at = NOW() dan A.replaced_by_id = A2.id. Bila ada tab/client
-- yang masih kirim A (race), kita bisa cek:
--   - revoked_at < (NOW - GRACE) → benign reuse → reissue dari A2
--   - revoked_at >= (NOW - GRACE) → suspicious reuse → revoke all sessions
--
-- Idempotent: pakai IF NOT EXISTS.

ALTER TABLE "public"."refresh_tokens"
  ADD COLUMN IF NOT EXISTS "revoked_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "replaced_by_id" UUID;
