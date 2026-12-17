-- CreateEnum
CREATE TYPE "public"."audit_action" AS ENUM ('CREATE_USER', 'UPDATE_USER', 'DELETE_USER', 'FORCE_DELETE_DOCUMENT', 'LOGIN', 'LOGOUT', 'UPDATE_GROUP');

-- CreateTable
CREATE TABLE "public"."audit_logs" (
    "id" UUID NOT NULL,
    "action" "public"."audit_action" NOT NULL,
    "description" TEXT,
    "actor_id" UUID NOT NULL,
    "target_id" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "public"."audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
