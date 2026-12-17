-- Reconcile historical schema drift between early migrations and schema.prisma idempotently

-- Drop legacy constraints/indexes that were replaced in schema.prisma
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_current_version_id_fkey";
DROP INDEX IF EXISTS "document_versions_scope_kind_scope_group_id_idx";
DROP INDEX IF EXISTS "document_versions_scope_kind_scope_user_id_idx";
DROP INDEX IF EXISTS "package_documents_package_id_doc_version_id_idx";

-- Alter existing tables
ALTER TABLE "audit_logs"
  ADD COLUMN IF NOT EXISTS "new_data" JSONB,
  ADD COLUMN IF NOT EXISTS "previous_data" JSONB,
  ADD COLUMN IF NOT EXISTS "target_type" "audit_target_type";

ALTER TABLE "document_versions"
  DROP COLUMN IF EXISTS "scope_group_id",
  DROP COLUMN IF EXISTS "scope_kind",
  DROP COLUMN IF EXISTS "scope_user_id",
  ADD COLUMN IF NOT EXISTS "certificate_issuer" TEXT,
  ADD COLUMN IF NOT EXISTS "certificate_serial" TEXT,
  ADD COLUMN IF NOT EXISTS "file_size" INTEGER,
  ADD COLUMN IF NOT EXISTS "hash_algorithm" TEXT NOT NULL DEFAULT 'SHA-256',
  ADD COLUMN IF NOT EXISTS "page_count" INTEGER,
  ADD COLUMN IF NOT EXISTS "storage_key" TEXT,
  ADD COLUMN IF NOT EXISTS "version_number" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "documents"
  ADD COLUMN IF NOT EXISTS "expires_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "signed_storage_key" TEXT;

ALTER TABLE "group_invitations"
  ADD COLUMN IF NOT EXISTS "usage_count" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "package_signatures"
  ADD COLUMN IF NOT EXISTS "consent_text" TEXT,
  ADD COLUMN IF NOT EXISTS "consent_timestamp" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "signed_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "signer_public_key" TEXT,
  ADD COLUMN IF NOT EXISTS "storage_key" TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'package_signatures'
      AND column_name = 'status'
      AND udt_name <> 'SignatureStatus'
  ) THEN
    ALTER TABLE "package_signatures" ALTER COLUMN "status" DROP DEFAULT;
    ALTER TABLE "package_signatures"
      ALTER COLUMN "status" TYPE "SignatureStatus"
      USING (
        CASE UPPER(COALESCE("status"::text, 'DRAFT'))
          WHEN 'DRAFT' THEN 'DRAFT'::"SignatureStatus"
          WHEN 'PENDING' THEN 'PENDING'::"SignatureStatus"
          WHEN 'SIGNED' THEN 'SIGNED'::"SignatureStatus"
          WHEN 'FINAL' THEN 'SIGNED'::"SignatureStatus"
          WHEN 'REJECTED' THEN 'REJECTED'::"SignatureStatus"
          ELSE 'DRAFT'::"SignatureStatus"
        END
      );
    ALTER TABLE "package_signatures" ALTER COLUMN "status" SET NOT NULL;
    ALTER TABLE "package_signatures" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
  END IF;
END $$;

ALTER TABLE "signatures_group"
  ADD COLUMN IF NOT EXISTS "consent_text" TEXT,
  ADD COLUMN IF NOT EXISTS "consent_timestamp" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "display_qr_code" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "qr_code_data_url" TEXT,
  ADD COLUMN IF NOT EXISTS "signer_public_key" TEXT,
  ADD COLUMN IF NOT EXISTS "signing_batch_id" UUID,
  ADD COLUMN IF NOT EXISTS "storage_key" TEXT,
  ALTER COLUMN "signed_at" DROP NOT NULL,
  ALTER COLUMN "signed_at" DROP DEFAULT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'signatures_group'
      AND column_name = 'status'
      AND udt_name <> 'SignatureStatus'
  ) THEN
    ALTER TABLE "signatures_group" ALTER COLUMN "status" DROP DEFAULT;
    ALTER TABLE "signatures_group"
      ALTER COLUMN "status" TYPE "SignatureStatus"
      USING (
        CASE UPPER(COALESCE("status"::text, 'DRAFT'))
          WHEN 'DRAFT' THEN 'DRAFT'::"SignatureStatus"
          WHEN 'PENDING' THEN 'PENDING'::"SignatureStatus"
          WHEN 'SIGNED' THEN 'SIGNED'::"SignatureStatus"
          WHEN 'FINAL' THEN 'SIGNED'::"SignatureStatus"
          WHEN 'REJECTED' THEN 'REJECTED'::"SignatureStatus"
          ELSE 'DRAFT'::"SignatureStatus"
        END
      );
    ALTER TABLE "signatures_group" ALTER COLUMN "status" SET NOT NULL;
    ALTER TABLE "signatures_group" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
  END IF;
END $$;

ALTER TABLE "signatures_personal"
  ADD COLUMN IF NOT EXISTS "consent_text" TEXT,
  ADD COLUMN IF NOT EXISTS "consent_timestamp" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "storage_key" TEXT,
  ALTER COLUMN "signed_at" DROP NOT NULL,
  ALTER COLUMN "signed_at" DROP DEFAULT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'signatures_personal'
      AND column_name = 'status'
      AND udt_name <> 'SignatureStatus'
  ) THEN
    ALTER TABLE "signatures_personal" ALTER COLUMN "status" DROP DEFAULT;
    ALTER TABLE "signatures_personal"
      ALTER COLUMN "status" TYPE "SignatureStatus"
      USING (
        CASE UPPER(COALESCE("status"::text, 'DRAFT'))
          WHEN 'DRAFT' THEN 'DRAFT'::"SignatureStatus"
          WHEN 'PENDING' THEN 'PENDING'::"SignatureStatus"
          WHEN 'SIGNED' THEN 'SIGNED'::"SignatureStatus"
          WHEN 'FINAL' THEN 'SIGNED'::"SignatureStatus"
          WHEN 'REJECTED' THEN 'REJECTED'::"SignatureStatus"
          ELSE 'DRAFT'::"SignatureStatus"
        END
      );
    ALTER TABLE "signatures_personal" ALTER COLUMN "status" SET NOT NULL;
    ALTER TABLE "signatures_personal" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
  END IF;
END $$;

ALTER TABLE "signing_jobs"
  ADD COLUMN IF NOT EXISTS "lease_until" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "next_retry_at" TIMESTAMP(3);

ALTER TABLE "signing_packages"
  ADD COLUMN IF NOT EXISTS "expires_at" TIMESTAMP(3);

ALTER TABLE "users"
  DROP COLUMN IF EXISTS "premium_until",
  ADD COLUMN IF NOT EXISTS "auth_provider" TEXT NOT NULL DEFAULT 'local',
  ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "google_id" TEXT,
  ADD COLUMN IF NOT EXISTS "last_login_at" TIMESTAMP(3),
  ALTER COLUMN "user_status" SET DEFAULT 'ACTIVE';

-- Create missing tables
CREATE TABLE IF NOT EXISTS "user_identities" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "identity_number" TEXT,
    "identity_type" TEXT DEFAULT 'KTP',
    "full_name" TEXT,
    "birth_date" TIMESTAMP(3),
    "kyc_status" "kyc_status" NOT NULL DEFAULT 'UNVERIFIED',
    "verified_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "certificate_id" TEXT,
    "psre_provider" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_identities_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "verification_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "is_used" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_tokens_pkey" PRIMARY KEY ("id")
);

-- Create indexes idempotently
CREATE UNIQUE INDEX IF NOT EXISTS "user_identities_user_id_key" ON "user_identities"("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "user_identities_identity_number_key" ON "user_identities"("identity_number");
CREATE INDEX IF NOT EXISTS "user_identities_kyc_status_idx" ON "user_identities"("kyc_status");

CREATE UNIQUE INDEX IF NOT EXISTS "verification_tokens_token_key" ON "verification_tokens"("token");
CREATE INDEX IF NOT EXISTS "verification_tokens_user_id_type_idx" ON "verification_tokens"("user_id", "type");
CREATE INDEX IF NOT EXISTS "verification_tokens_token_idx" ON "verification_tokens"("token");

CREATE INDEX IF NOT EXISTS "audit_logs_target_type_target_id_idx" ON "audit_logs"("target_type", "target_id");

CREATE UNIQUE INDEX IF NOT EXISTS "document_versions_id_document_id_key" ON "document_versions"("id", "document_id");
CREATE UNIQUE INDEX IF NOT EXISTS "document_versions_document_id_version_number_key" ON "document_versions"("document_id", "version_number");

CREATE INDEX IF NOT EXISTS "documents_expires_at_idx" ON "documents"("expires_at");
CREATE UNIQUE INDEX IF NOT EXISTS "documents_current_version_id_id_key" ON "documents"("current_version_id", "id");

CREATE UNIQUE INDEX IF NOT EXISTS "package_documents_package_id_doc_version_id_key" ON "package_documents"("package_id", "doc_version_id");

CREATE INDEX IF NOT EXISTS "signatures_group_signer_id_status_idx" ON "signatures_group"("signer_id", "status");
CREATE INDEX IF NOT EXISTS "signatures_personal_signer_id_status_idx" ON "signatures_personal"("signer_id", "status");

CREATE INDEX IF NOT EXISTS "signing_jobs_status_lease_until_idx" ON "signing_jobs"("status", "lease_until");
CREATE INDEX IF NOT EXISTS "signing_packages_expires_at_idx" ON "signing_packages"("expires_at");

CREATE UNIQUE INDEX IF NOT EXISTS "users_google_id_key" ON "users"("google_id");
CREATE INDEX IF NOT EXISTS "users_deleted_at_idx" ON "users"("deleted_at");

-- Ensure foreign keys match schema.prisma delete semantics
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_identities_user_id_fkey') THEN
    ALTER TABLE "user_identities"
      ADD CONSTRAINT "user_identities_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'verification_tokens_user_id_fkey') THEN
    ALTER TABLE "verification_tokens"
      ADD CONSTRAINT "verification_tokens_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'documents_user_id_fkey' AND confdeltype = 'r'
  ) THEN
    ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_user_id_fkey";
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'documents_current_version_id_id_fkey') THEN
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_current_version_id_id_fkey"
      FOREIGN KEY ("current_version_id", "id") REFERENCES "document_versions"("id", "document_id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'signatures_personal_signer_id_fkey' AND confdeltype = 'r'
  ) THEN
    ALTER TABLE "signatures_personal" DROP CONSTRAINT IF EXISTS "signatures_personal_signer_id_fkey";
    ALTER TABLE "signatures_personal"
      ADD CONSTRAINT "signatures_personal_signer_id_fkey"
      FOREIGN KEY ("signer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'signatures_group_signer_id_fkey' AND confdeltype = 'r'
  ) THEN
    ALTER TABLE "signatures_group" DROP CONSTRAINT IF EXISTS "signatures_group_signer_id_fkey";
    ALTER TABLE "signatures_group"
      ADD CONSTRAINT "signatures_group_signer_id_fkey"
      FOREIGN KEY ("signer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'signing_packages_user_id_fkey' AND confdeltype = 'r'
  ) THEN
    ALTER TABLE "signing_packages" DROP CONSTRAINT IF EXISTS "signing_packages_user_id_fkey";
    ALTER TABLE "signing_packages"
      ADD CONSTRAINT "signing_packages_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'package_signatures_signer_id_fkey' AND confdeltype = 'r'
  ) THEN
    ALTER TABLE "package_signatures" DROP CONSTRAINT IF EXISTS "package_signatures_signer_id_fkey";
    ALTER TABLE "package_signatures"
      ADD CONSTRAINT "package_signatures_signer_id_fkey"
      FOREIGN KEY ("signer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'audit_logs_actor_id_fkey' AND confdeltype = 'r'
  ) THEN
    ALTER TABLE "audit_logs" DROP CONSTRAINT IF EXISTS "audit_logs_actor_id_fkey";
    ALTER TABLE "audit_logs"
      ADD CONSTRAINT "audit_logs_actor_id_fkey"
      FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
