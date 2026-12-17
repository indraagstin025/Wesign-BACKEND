-- Hardening modul User/Profile:
-- 1. Enum audit untuk pembuatan laporan user.
-- 2. Normalisasi foto aktif ganda sebelum partial unique index.
-- 3. Partial unique index: satu foto aktif per user.
--
-- CATATAN: ALTER TYPE ... ADD VALUE tidak boleh berada di dalam blok
-- transaksi. Prisma migrate menjalankan statement ini di luar transaksi.

ALTER TYPE "public"."audit_action" ADD VALUE IF NOT EXISTS 'CREATE_USER_REPORT';

-- Data lama dapat memiliki lebih dari satu baris is_active = true karena
-- lifecycle foto sebelumnya tidak transaksional. Pertahankan baris aktif
-- terbaru per user, nonaktifkan sisanya.
WITH ranked_active AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "user_id"
      ORDER BY "created_at" DESC, "id" DESC
    ) AS rn
  FROM "user_profile_pictures"
  WHERE "isActive" = true
)
UPDATE "user_profile_pictures" AS p
SET "isActive" = false
FROM ranked_active AS r
WHERE p."id" = r."id"
  AND r.rn > 1;

-- Prisma schema tidak dapat merepresentasikan partial index, jadi index ini
-- dijaga lewat migrasi. Repository tetap melakukan row lock + updateMany
-- sebagai pertahanan berlapis.
CREATE UNIQUE INDEX IF NOT EXISTS "user_profile_pictures_one_active_per_user"
  ON "user_profile_pictures" ("user_id")
  WHERE "isActive" = true;
