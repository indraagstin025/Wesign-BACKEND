-- CreateIndex
CREATE INDEX "document_versions_document_id_idx" ON "public"."document_versions"("document_id");

-- CreateIndex
CREATE INDEX "documents_user_id_idx" ON "public"."documents"("user_id");

-- CreateIndex
CREATE INDEX "documents_group_id_idx" ON "public"."documents"("group_id");

-- CreateIndex
CREATE INDEX "documents_status_idx" ON "public"."documents"("status");

-- CreateIndex
CREATE INDEX "documents_user_id_status_idx" ON "public"."documents"("user_id", "status");

-- CreateIndex
CREATE INDEX "group_document_signers_user_id_idx" ON "public"."group_document_signers"("user_id");

-- CreateIndex
CREATE INDEX "group_document_signers_document_id_idx" ON "public"."group_document_signers"("document_id");

-- CreateIndex
CREATE INDEX "group_document_signers_status_idx" ON "public"."group_document_signers"("status");

-- CreateIndex
CREATE INDEX "group_document_signers_user_id_status_idx" ON "public"."group_document_signers"("user_id", "status");

-- CreateIndex
CREATE INDEX "group_invitations_group_id_idx" ON "public"."group_invitations"("group_id");

-- CreateIndex
CREATE INDEX "group_invitations_inviter_id_idx" ON "public"."group_invitations"("inviter_id");

-- CreateIndex
CREATE INDEX "group_members_group_id_idx" ON "public"."group_members"("group_id");

-- CreateIndex
CREATE INDEX "group_members_user_id_idx" ON "public"."group_members"("user_id");

-- CreateIndex
CREATE INDEX "group_members_group_id_user_id_idx" ON "public"."group_members"("group_id", "user_id");

-- CreateIndex
CREATE INDEX "groups_admin_id_idx" ON "public"."groups"("admin_id");

-- CreateIndex
CREATE INDEX "package_documents_package_id_idx" ON "public"."package_documents"("package_id");

-- CreateIndex
CREATE INDEX "package_documents_doc_version_id_idx" ON "public"."package_documents"("doc_version_id");

-- CreateIndex
CREATE INDEX "package_signatures_signer_id_idx" ON "public"."package_signatures"("signer_id");

-- CreateIndex
CREATE INDEX "package_signatures_package_document_id_idx" ON "public"."package_signatures"("package_document_id");

-- CreateIndex
CREATE INDEX "signatures_group_signer_id_idx" ON "public"."signatures_group"("signer_id");

-- CreateIndex
CREATE INDEX "signatures_group_document_version_id_idx" ON "public"."signatures_group"("document_version_id");

-- CreateIndex
CREATE INDEX "signatures_group_signer_id_status_idx" ON "public"."signatures_group"("signer_id", "status");

-- CreateIndex
CREATE INDEX "signatures_personal_signer_id_idx" ON "public"."signatures_personal"("signer_id");

-- CreateIndex
CREATE INDEX "signatures_personal_document_version_id_idx" ON "public"."signatures_personal"("document_version_id");

-- CreateIndex
CREATE INDEX "signatures_personal_signer_id_status_idx" ON "public"."signatures_personal"("signer_id", "status");

-- CreateIndex
CREATE INDEX "signing_packages_user_id_idx" ON "public"."signing_packages"("user_id");

-- CreateIndex
CREATE INDEX "transactions_user_id_idx" ON "public"."transactions"("user_id");

-- CreateIndex
CREATE INDEX "transactions_status_idx" ON "public"."transactions"("status");
