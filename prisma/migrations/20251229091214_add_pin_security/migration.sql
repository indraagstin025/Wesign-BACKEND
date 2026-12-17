-- AlterTable
ALTER TABLE "public"."package_signatures" ADD COLUMN     "locked_until" TIMESTAMP(3),
ADD COLUMN     "retry_count" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "public"."signatures_group" ADD COLUMN     "locked_until" TIMESTAMP(3),
ADD COLUMN     "retry_count" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "public"."signatures_personal" ADD COLUMN     "locked_until" TIMESTAMP(3),
ADD COLUMN     "retry_count" INTEGER NOT NULL DEFAULT 0;
