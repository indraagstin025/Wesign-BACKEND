/*
  Warnings:

  - A unique constraint covering the columns `[user_id,hash]` on the table `document_versions` will be added. If there are existing duplicate values, this will fail.
  - Made the column `user_id` on table `document_versions` required. This step will fail if there are existing NULL values in that column.

*/
-- DropForeignKey
ALTER TABLE "public"."document_versions" DROP CONSTRAINT "document_versions_user_id_fkey";

-- DropForeignKey
ALTER TABLE "public"."groups" DROP CONSTRAINT "groups_admin_id_fkey";

-- DropIndex
DROP INDEX "public"."document_versions_document_id_hash_key";

-- AlterTable
ALTER TABLE "public"."document_versions" ALTER COLUMN "user_id" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_user_id_hash_key" ON "public"."document_versions"("user_id", "hash");

-- AddForeignKey
ALTER TABLE "public"."groups" ADD CONSTRAINT "groups_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
