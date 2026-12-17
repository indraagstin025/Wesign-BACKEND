/*
  Schema Cleanup Migration:
  1. Drop Transaction table (dead code - payment feature removed)
  2. Add 'member' to GroupMemberRole enum
  3. Remove TRANSACTION_SUCCESS/CANCELLED from AuditAction enum
  4. Add updatedAt to SigningPackage (was missing)
  5. Fix SigningPackage createdAt column mapping
  6. Add ON DELETE SET NULL to GroupDocumentSigner.signatureGroupId FK
*/

-- Step 1: Fix GroupDocumentSigner FK to add ON DELETE SET NULL
ALTER TABLE "public"."group_document_signers" DROP CONSTRAINT IF EXISTS "group_document_signers_signature_group_id_fkey";
ALTER TABLE "public"."group_document_signers" ADD CONSTRAINT "group_document_signers_signature_group_id_fkey" FOREIGN KEY ("signature_group_id") REFERENCES "public"."signatures_group"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Step 2: Add 'member' to GroupMemberRole enum
ALTER TYPE "public"."group_member_role" ADD VALUE IF NOT EXISTS 'member';

-- Step 3: Clean up audit_logs with deprecated TRANSACTION values BEFORE enum migration
DELETE FROM "public"."audit_logs" WHERE "action"::text IN ('TRANSACTION_SUCCESS', 'TRANSACTION_CANCELLED');

-- Step 4: Recreate AuditAction enum without TRANSACTION values
BEGIN;
CREATE TYPE "public"."audit_action_new" AS ENUM ('CREATE_USER', 'UPDATE_USER', 'DELETE_USER', 'FORCE_DELETE_DOCUMENT', 'DELETE_PACKAGE', 'LOGIN', 'LOGOUT', 'UPDATE_GROUP', 'SIGN_DOCUMENT_PERSONAL', 'SIGN_DOCUMENT_GROUP', 'SIGN_PACKAGE', 'RESOLVE_USER_REPORT');
ALTER TABLE "public"."audit_logs" ALTER COLUMN "action" TYPE "public"."audit_action_new" USING ("action"::text::"public"."audit_action_new");
ALTER TYPE "public"."audit_action" RENAME TO "audit_action_old";
ALTER TYPE "public"."audit_action_new" RENAME TO "audit_action";
DROP TYPE "public"."audit_action_old";
COMMIT;

-- Step 5: Drop Transaction table
ALTER TABLE "public"."transactions" DROP CONSTRAINT IF EXISTS "transactions_user_id_fkey";
DROP TABLE IF EXISTS "public"."transactions";

-- Step 6: Fix SigningPackage - rename createdAt to created_at, add updated_at
DROP INDEX IF EXISTS "public"."signing_packages_createdAt_idx";
ALTER TABLE "public"."signing_packages" RENAME COLUMN "createdAt" TO "created_at";
ALTER TABLE "public"."signing_packages" ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Step 7: Recreate index with new column name
CREATE INDEX "signing_packages_created_at_idx" ON "public"."signing_packages"("created_at");
