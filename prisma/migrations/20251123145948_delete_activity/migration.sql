/*
  Warnings:

  - You are about to drop the `document_activities` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "public"."document_activities" DROP CONSTRAINT "document_activities_document_id_fkey";

-- DropTable
DROP TABLE "public"."document_activities";
