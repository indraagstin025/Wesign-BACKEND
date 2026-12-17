-- AlterTable
ALTER TABLE "public"."document_versions" ADD COLUMN     "digital_signature" TEXT;

-- AlterTable
ALTER TABLE "public"."signatures_personal" ADD COLUMN     "signer_public_key" TEXT;
