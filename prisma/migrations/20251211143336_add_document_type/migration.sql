-- AlterTable
ALTER TABLE "public"."documents" ADD COLUMN     "document_type" TEXT DEFAULT 'General';

-- CreateTable
CREATE TABLE "public"."api_request_logs" (
    "id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "statusCode" INTEGER NOT NULL,
    "duration" INTEGER NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" UUID,

    CONSTRAINT "api_request_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "api_request_logs_created_at_idx" ON "public"."api_request_logs"("created_at");

-- CreateIndex
CREATE INDEX "api_request_logs_user_id_idx" ON "public"."api_request_logs"("user_id");

-- AddForeignKey
ALTER TABLE "public"."api_request_logs" ADD CONSTRAINT "api_request_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
