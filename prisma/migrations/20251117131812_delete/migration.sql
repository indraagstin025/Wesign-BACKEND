/*
  Warnings:

  - You are about to drop the `signing_batches` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "public"."signatures_personal" DROP CONSTRAINT "signatures_personal_signing_batch_id_fkey";

-- DropForeignKey
ALTER TABLE "public"."signing_batches" DROP CONSTRAINT "signing_batches_user_id_fkey";

-- DropTable
DROP TABLE "public"."signing_batches";
