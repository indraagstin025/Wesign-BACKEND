-- AlterTable
ALTER TABLE "public"."signatures_personal" ADD COLUMN     "signing_batch_id" UUID;

-- CreateTable
CREATE TABLE "public"."signing_batches" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "signing_batches_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "public"."signatures_personal" ADD CONSTRAINT "signatures_personal_signing_batch_id_fkey" FOREIGN KEY ("signing_batch_id") REFERENCES "public"."signing_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."signing_batches" ADD CONSTRAINT "signing_batches_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
