ALTER TABLE "document_versions"
  ADD COLUMN "scope_kind" TEXT,
  ADD COLUMN "scope_user_id" UUID,
  ADD COLUMN "scope_group_id" INTEGER;

UPDATE "document_versions" AS v
SET
  "scope_kind" = CASE
    WHEN d."group_id" IS NOT NULL THEN 'group'
    WHEN d."document_type" = 'PackageItem' THEN 'packageItem'
    ELSE 'personal'
  END,
  "scope_user_id" = d."user_id",
  "scope_group_id" = d."group_id"
FROM "documents" AS d
WHERE v."document_id" = d."id";

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "documents"
    WHERE "group_id" IS NULL
      AND "document_type" <> 'PackageItem'
    GROUP BY "user_id", "title"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot add unique index documents_personal_title_unique: duplicate personal titles exist.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "documents"
    WHERE "group_id" IS NOT NULL
    GROUP BY "group_id", "title"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot add unique index documents_group_title_unique: duplicate group titles exist.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "document_versions"
    WHERE "scope_kind" = 'personal'
      AND "hash" IS NOT NULL
    GROUP BY "scope_user_id", "hash"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot add unique index document_versions_personal_hash_unique: duplicate personal hashes exist.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "document_versions"
    WHERE "scope_kind" = 'group'
      AND "hash" IS NOT NULL
    GROUP BY "scope_group_id", "hash"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot add unique index document_versions_group_hash_unique: duplicate group hashes exist.';
  END IF;
END $$;

ALTER TABLE "document_versions"
  ALTER COLUMN "scope_kind" SET NOT NULL,
  ALTER COLUMN "scope_user_id" SET NOT NULL,
  ADD CONSTRAINT "document_versions_scope_kind_check"
    CHECK ("scope_kind" IN ('personal', 'group', 'packageItem'));

CREATE INDEX "document_versions_scope_kind_scope_user_id_idx"
  ON "document_versions" ("scope_kind", "scope_user_id");

CREATE INDEX "document_versions_scope_kind_scope_group_id_idx"
  ON "document_versions" ("scope_kind", "scope_group_id");

CREATE UNIQUE INDEX "documents_personal_title_unique"
  ON "documents" ("user_id", "title")
  WHERE "group_id" IS NULL
    AND "document_type" <> 'PackageItem';

CREATE UNIQUE INDEX "documents_group_title_unique"
  ON "documents" ("group_id", "title")
  WHERE "group_id" IS NOT NULL;

CREATE UNIQUE INDEX "document_versions_personal_hash_unique"
  ON "document_versions" ("scope_user_id", "hash")
  WHERE "scope_kind" = 'personal'
    AND "hash" IS NOT NULL;

CREATE UNIQUE INDEX "document_versions_group_hash_unique"
  ON "document_versions" ("scope_group_id", "hash")
  WHERE "scope_kind" = 'group'
    AND "hash" IS NOT NULL;
