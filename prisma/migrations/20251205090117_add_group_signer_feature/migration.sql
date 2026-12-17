-- CreateTable
CREATE TABLE "public"."group_document_signers" (
    "id" UUID NOT NULL,
    "status" "public"."SignatureStatus" NOT NULL DEFAULT 'PENDING',
    "order" INTEGER NOT NULL DEFAULT 1,
    "document_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "signature_group_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "group_document_signers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "group_document_signers_signature_group_id_key" ON "public"."group_document_signers"("signature_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "group_document_signers_document_id_user_id_key" ON "public"."group_document_signers"("document_id", "user_id");

-- AddForeignKey
ALTER TABLE "public"."group_document_signers" ADD CONSTRAINT "group_document_signers_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."group_document_signers" ADD CONSTRAINT "group_document_signers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."group_document_signers" ADD CONSTRAINT "group_document_signers_signature_group_id_fkey" FOREIGN KEY ("signature_group_id") REFERENCES "public"."signatures_group"("id") ON DELETE SET NULL ON UPDATE CASCADE;
