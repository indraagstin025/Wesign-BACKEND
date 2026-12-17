-- AlterTable
ALTER TABLE "public"."signing_packages" ADD COLUMN     "deleted_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "signing_packages_deleted_at_idx" ON "public"."signing_packages"("deleted_at");
