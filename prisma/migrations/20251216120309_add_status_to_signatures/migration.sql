-- AlterTable
ALTER TABLE "public"."signatures_group" ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'draft';

-- AlterTable
ALTER TABLE "public"."signatures_personal" ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'draft';
