/*
  Warnings:

  - A unique constraint covering the columns `[document_id,hash]` on the table `document_versions` will be added. If there are existing duplicate values, this will fail.

*/
-- DropForeignKey
ALTER TABLE "public"."groups" DROP CONSTRAINT "groups_admin_id_fkey";

-- DropIndex
DROP INDEX "public"."document_versions_user_id_hash_key";

-- AlterTable
ALTER TABLE "public"."document_versions" ALTER COLUMN "user_id" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_document_id_hash_key" ON "public"."document_versions"("document_id", "hash");

-- AddForeignKey
ALTER TABLE "public"."document_versions" ADD CONSTRAINT "document_versions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."groups" ADD CONSTRAINT "groups_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
