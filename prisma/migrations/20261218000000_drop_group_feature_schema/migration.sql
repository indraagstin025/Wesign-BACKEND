-- Drop Group feature tables, columns, indexes, and enums safely & idempotently

-- 1. Remove legacy Group signing jobs and Group-owned documents before dropping columns/enum values
DELETE FROM "signing_jobs" WHERE "type"::text = 'group_finalize';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'documents'
      AND column_name = 'group_id'
  ) THEN
    DELETE FROM "documents" WHERE "group_id" IS NOT NULL;
  END IF;
END $$;

-- 2. AlterEnum: remove 'group_finalize' from signing_job_type
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'signing_job_type'
      AND e.enumlabel = 'group_finalize'
  ) THEN
    CREATE TYPE "signing_job_type_new" AS ENUM ('personal', 'package');
    ALTER TABLE "signing_jobs"
      ALTER COLUMN "type" TYPE "signing_job_type_new"
      USING ("type"::text::"signing_job_type_new");
    ALTER TYPE "signing_job_type" RENAME TO "signing_job_type_old";
    ALTER TYPE "signing_job_type_new" RENAME TO "signing_job_type";
    DROP TYPE "public"."signing_job_type_old";
  END IF;
END $$;

-- 3. Drop Foreign Keys
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_group_id_fkey";
ALTER TABLE "signing_jobs" DROP CONSTRAINT IF EXISTS "signing_jobs_group_id_fkey";
ALTER TABLE IF EXISTS "group_document_signers" DROP CONSTRAINT IF EXISTS "group_document_signers_document_id_fkey";
ALTER TABLE IF EXISTS "group_document_signers" DROP CONSTRAINT IF EXISTS "group_document_signers_signature_group_id_fkey";
ALTER TABLE IF EXISTS "group_document_signers" DROP CONSTRAINT IF EXISTS "group_document_signers_user_id_fkey";
ALTER TABLE IF EXISTS "group_invitations" DROP CONSTRAINT IF EXISTS "group_invitations_group_id_fkey";
ALTER TABLE IF EXISTS "group_invitations" DROP CONSTRAINT IF EXISTS "group_invitations_inviter_id_fkey";
ALTER TABLE IF EXISTS "group_members" DROP CONSTRAINT IF EXISTS "group_members_group_id_fkey";
ALTER TABLE IF EXISTS "group_members" DROP CONSTRAINT IF EXISTS "group_members_user_id_fkey";
ALTER TABLE IF EXISTS "groups" DROP CONSTRAINT IF EXISTS "groups_admin_id_fkey";
ALTER TABLE IF EXISTS "signatures_group" DROP CONSTRAINT IF EXISTS "signatures_group_document_version_id_fkey";
ALTER TABLE IF EXISTS "signatures_group" DROP CONSTRAINT IF EXISTS "signatures_group_signer_id_fkey";

-- 4. Drop Indexes referencing group_id
DROP INDEX IF EXISTS "documents_group_id_idx";
DROP INDEX IF EXISTS "documents_group_title_unique";
DROP INDEX IF EXISTS "documents_personal_title_unique";
DROP INDEX IF EXISTS "signing_jobs_group_id_idx";

-- 5. Drop Columns
ALTER TABLE "documents" DROP COLUMN IF EXISTS "group_id";
ALTER TABLE "signing_jobs" DROP COLUMN IF EXISTS "group_id";

-- 6. Drop Tables
DROP TABLE IF EXISTS "group_document_signers";
DROP TABLE IF EXISTS "group_invitations";
DROP TABLE IF EXISTS "group_members";
DROP TABLE IF EXISTS "signatures_group";
DROP TABLE IF EXISTS "groups";

-- 7. Drop Enums
DROP TYPE IF EXISTS "InvitationStatus";
DROP TYPE IF EXISTS "group_member_role";
