-- AlterTable
ALTER TABLE "public"."document_versions" ADD COLUMN     "description" TEXT;

-- AlterTable
ALTER TABLE "public"."package_signatures" ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'draft';
