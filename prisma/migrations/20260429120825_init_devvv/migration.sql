/*
  Warnings:

  - A unique constraint covering the columns `[group_id,user_id]` on the table `group_members` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "public"."group_members_group_id_user_id_idx";

-- CreateIndex
CREATE UNIQUE INDEX "group_members_group_id_user_id_key" ON "public"."group_members"("group_id", "user_id");
