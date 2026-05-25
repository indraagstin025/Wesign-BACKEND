-- CreateEnum
CREATE TYPE "signing_job_type" AS ENUM ('personal', 'group_finalize', 'package');

-- CreateEnum
CREATE TYPE "signing_job_status" AS ENUM ('queued', 'processing', 'completed', 'failed', 'cancelled');

-- CreateTable
CREATE TABLE "signing_jobs" (
    "id" UUID NOT NULL,
    "type" "signing_job_type" NOT NULL,
    "status" "signing_job_status" NOT NULL DEFAULT 'queued',
    "user_id" UUID NOT NULL,
    "document_id" UUID,
    "group_id" INTEGER,
    "package_id" UUID,
    "idempotency_key" TEXT,
    "payload_json" JSONB NOT NULL,
    "result_json" JSONB,
    "error_message" TEXT,
    "error_code" TEXT,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "locked_at" TIMESTAMP(3),
    "locked_by" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "failed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signing_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "signing_jobs_user_id_created_at_idx" ON "signing_jobs"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "signing_jobs_status_created_at_idx" ON "signing_jobs"("status", "created_at");

-- CreateIndex
CREATE INDEX "signing_jobs_status_locked_at_idx" ON "signing_jobs"("status", "locked_at");

-- CreateIndex
CREATE INDEX "signing_jobs_type_status_idx" ON "signing_jobs"("type", "status");

-- CreateIndex
CREATE INDEX "signing_jobs_document_id_idx" ON "signing_jobs"("document_id");

-- CreateIndex
CREATE INDEX "signing_jobs_group_id_idx" ON "signing_jobs"("group_id");

-- CreateIndex
CREATE INDEX "signing_jobs_package_id_idx" ON "signing_jobs"("package_id");

-- CreateIndex
CREATE UNIQUE INDEX "signing_jobs_user_id_idempotency_key_key" ON "signing_jobs"("user_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "signing_jobs" ADD CONSTRAINT "signing_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_jobs" ADD CONSTRAINT "signing_jobs_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_jobs" ADD CONSTRAINT "signing_jobs_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_jobs" ADD CONSTRAINT "signing_jobs_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "signing_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
