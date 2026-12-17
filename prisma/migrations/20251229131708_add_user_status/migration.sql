-- AlterTable
ALTER TABLE "public"."users" ADD COLUMN     "premium_until" TIMESTAMP(3),
ADD COLUMN     "user_status" TEXT NOT NULL DEFAULT 'FREE';
