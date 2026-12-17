-- CreateIndex
CREATE INDEX "document_versions_hash_idx" ON "public"."document_versions"("hash");

-- CreateIndex
CREATE INDEX "package_documents_package_id_doc_version_id_idx" ON "public"."package_documents"("package_id", "doc_version_id");
