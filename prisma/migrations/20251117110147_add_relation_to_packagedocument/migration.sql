-- CreateTable
CREATE TABLE "public"."signing_packages" (
    "id" UUID NOT NULL,
    "title" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" UUID NOT NULL,

    CONSTRAINT "signing_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."package_documents" (
    "id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "doc_version_id" UUID NOT NULL,
    "order" INTEGER NOT NULL,

    CONSTRAINT "package_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."package_signatures" (
    "id" UUID NOT NULL,
    "package_document_id" UUID NOT NULL,
    "signature_image_url" TEXT NOT NULL,
    "page_number" INTEGER NOT NULL,
    "positionX" DOUBLE PRECISION NOT NULL,
    "positionY" DOUBLE PRECISION NOT NULL,
    "width" DOUBLE PRECISION NOT NULL,
    "height" DOUBLE PRECISION NOT NULL,
    "signer_id" UUID NOT NULL,

    CONSTRAINT "package_signatures_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "public"."signing_packages" ADD CONSTRAINT "signing_packages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."package_documents" ADD CONSTRAINT "package_documents_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "public"."signing_packages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."package_documents" ADD CONSTRAINT "package_documents_doc_version_id_fkey" FOREIGN KEY ("doc_version_id") REFERENCES "public"."document_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."package_signatures" ADD CONSTRAINT "package_signatures_package_document_id_fkey" FOREIGN KEY ("package_document_id") REFERENCES "public"."package_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."package_signatures" ADD CONSTRAINT "package_signatures_signer_id_fkey" FOREIGN KEY ("signer_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
