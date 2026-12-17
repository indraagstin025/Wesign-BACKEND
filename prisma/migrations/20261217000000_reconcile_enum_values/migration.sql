-- Reconcile enum types and values present in schema.prisma before referencing new enum defaults
DO $$
BEGIN
  CREATE TYPE "kyc_status" AS ENUM ('UNVERIFIED', 'PENDING', 'VERIFIED', 'REJECTED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE "audit_target_type" AS ENUM ('USER', 'DOCUMENT', 'DOCUMENT_VERSION', 'SIGNATURE', 'PACKAGE', 'GROUP');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TYPE "SignatureStatus" ADD VALUE IF NOT EXISTS 'DRAFT';

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'LOGIN_GOOGLE';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'VERIFY_EMAIL';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'RESET_PASSWORD';

ALTER TYPE "document_status" ADD VALUE IF NOT EXISTS 'rejected';
ALTER TYPE "document_status" ADD VALUE IF NOT EXISTS 'expired';
