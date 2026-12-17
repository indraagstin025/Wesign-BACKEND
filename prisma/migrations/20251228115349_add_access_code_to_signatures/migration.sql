-- AlterTable
ALTER TABLE "public"."package_signatures" ADD COLUMN     "access_code" TEXT;

-- AlterTable
ALTER TABLE "public"."signatures_group" ADD COLUMN     "access_code" TEXT;

-- AlterTable
ALTER TABLE "public"."signatures_personal" ADD COLUMN     "access_code" TEXT;
