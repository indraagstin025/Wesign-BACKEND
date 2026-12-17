-- AlterTable
ALTER TABLE "signatures_group" ADD COLUMN     "category" TEXT NOT NULL DEFAULT 'signing',
ADD COLUMN     "metadata" JSONB;
