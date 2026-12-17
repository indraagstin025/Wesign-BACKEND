-- AlterEnum: Add new values to signing_method enum
ALTER TYPE "signing_method" ADD VALUE IF NOT EXISTS 'typed';
ALTER TYPE "signing_method" ADD VALUE IF NOT EXISTS 'upload';
ALTER TYPE "signing_method" ADD VALUE IF NOT EXISTS 'initial';
ALTER TYPE "signing_method" ADD VALUE IF NOT EXISTS 'stamp';
ALTER TYPE "signing_method" ADD VALUE IF NOT EXISTS 'text';
ALTER TYPE "signing_method" ADD VALUE IF NOT EXISTS 'date';

-- AlterTable: Add category and metadata to signatures_personal
ALTER TABLE "signatures_personal" ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'signing';
ALTER TABLE "signatures_personal" ADD COLUMN IF NOT EXISTS "metadata" JSONB;

-- AlterTable: Add category and metadata to signature_groups (if table exists)
DO $$
BEGIN
  IF EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'signature_groups') THEN
    ALTER TABLE "signature_groups" ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'signing';
    ALTER TABLE "signature_groups" ADD COLUMN IF NOT EXISTS "metadata" JSONB;
  END IF;
END $$;
