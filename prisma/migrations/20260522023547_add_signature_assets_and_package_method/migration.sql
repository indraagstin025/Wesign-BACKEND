-- [DRIFT-FIX] Tabel `signature_assets` ada di schema.prisma sejak refactor
-- besar, tapi migration SQL-nya tidak pernah di-generate -> production DB
-- tidak punya tabel ini -> error saat user akses /api/signatures/assets.
--
-- Migration ini juga sekalian sync 2 drift kecil lain yang ke-detect:
-- 1. Enum `audit_action` butuh value baru `ROLLBACK_DOCUMENT_VERSION`
-- 2. Tabel `package_signatures` butuh kolom `category`, `metadata`, `method`
--    (signing tools fields yang dipakai di personal/group sudah, tapi
--    package belum ke-add di migration)
--
-- Idempotent dengan IF NOT EXISTS supaya aman re-run di environment yang
-- mungkin sudah punya sebagian (mis. dev DB yang prisma db push).

-- [1] AlterEnum: tambah ROLLBACK_DOCUMENT_VERSION ke audit_action
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'ROLLBACK_DOCUMENT_VERSION';

-- [2] AlterTable package_signatures: tambah category + metadata + method
ALTER TABLE "package_signatures"
  ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'signing',
  ADD COLUMN IF NOT EXISTS "metadata" JSONB,
  ADD COLUMN IF NOT EXISTS "method" "signing_method" NOT NULL DEFAULT 'canvas';

-- [3] CreateTable signature_assets
CREATE TABLE IF NOT EXISTS "signature_assets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "image_url" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "label" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signature_assets_pkey" PRIMARY KEY ("id")
);

-- [4] Indexes signature_assets
CREATE INDEX IF NOT EXISTS "signature_assets_user_id_type_idx"
  ON "signature_assets"("user_id", "type");

CREATE INDEX IF NOT EXISTS "signature_assets_user_id_is_default_idx"
  ON "signature_assets"("user_id", "is_default");

-- [5] FK signature_assets.user_id -> users.id (Cascade on user delete).
-- Kalau constraint dengan nama yang sama sudah ada (rare tapi possible),
-- skip; kalau belum, tambah.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'signature_assets_user_id_fkey'
  ) THEN
    ALTER TABLE "signature_assets"
      ADD CONSTRAINT "signature_assets_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END$$;
