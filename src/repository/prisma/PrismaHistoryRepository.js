import HistoryRepository from "../interface/HistoryRepository.js";
import CommonError from "../../errors/CommonError.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PrismaHistoryRepository extends HistoryRepository {
  constructor(prisma) {
    super();
    if (!prisma) {
      throw CommonError.InternalServerError("Prisma Client harus disediakan.");
    }
    this.prisma = prisma;
  }

  async findPersonalSignatures(userId) {
    try {
      return await this.prisma.signaturePersonal.findMany({
        where: { signerId: userId },
        orderBy: [
          { signedAt: { sort: "desc", nulls: "last" } },
          { id: "desc" },
        ],
        select: {
          id: true,
          signedAt: true,
          ipAddress: true,
          documentVersion: {
            select: {
              document: { select: { title: true } },
            },
          },
        },
      });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mengambil history personal: ${error.message}`);
    }
  }

  async findGroupSignatures(userId) {
    try {
      return await this.prisma.signatureGroup.findMany({
        where: { signerId: userId },
        orderBy: [
          { signedAt: { sort: "desc", nulls: "last" } },
          { id: "desc" },
        ],
        select: {
          id: true,
          signedAt: true,
          ipAddress: true,
          documentVersion: {
            select: {
              document: { select: { title: true } },
            },
          },
        },
      });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mengambil history group: ${error.message}`);
    }
  }

  async findPackageSignatures(userId) {
    try {
      return await this.prisma.packageSignature.findMany({
        where: { signerId: userId },
        orderBy: { createdAt: "desc" }, // Perhatikan fieldnya createdAt di schema paket
        select: {
          id: true,
          createdAt: true,
          ipAddress: true,
          packageDocument: {
            select: {
              docVersion: {
                select: {
                  document: { select: { title: true } },
                },
              },
            },
          },
        },
      });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mengambil history package: ${error.message}`);
    }
  }

  /**
   * Mengambil seluruh riwayat tanda tangan (PERSONAL, GROUP, PACKAGE) langsung
   * dengan paginasi SQL `UNION ALL` + `LIMIT/OFFSET` (`PERF-05`), termasuk
   * filter eksplisit `deleted_at IS NULL` untuk tabel soft-delete.
   *
   * @param {string} userId
   * @param {{ page?: number, limit?: number }} [options]
   * @returns {Promise<{ data: Array, total: number }>}
   */
  async findAllSigningHistoryPaginated(userId, { page = 1, limit = 50 } = {}) {
    if (!UUID_REGEX.test(String(userId || ""))) {
      throw CommonError.BadRequest("User ID tidak valid.");
    }

    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
    const offset = (safePage - 1) * safeLimit;

    try {
      const [rows, countRows] = await Promise.all([
        this.prisma.$queryRaw`
          SELECT
            h."id"::text AS "id",
            h."type" AS "type",
            h."documentTitle" AS "documentTitle",
            h."signedAt" AS "signedAt",
            h."ipAddress" AS "ipAddress"
          FROM (
            SELECT
              sp."id" AS "id",
              'PERSONAL'::text AS "type",
              COALESCE(d."title", 'Unknown Document') AS "documentTitle",
              sp."signed_at" AS "signedAt",
              sp."ip_address" AS "ipAddress"
            FROM "public"."signatures_personal" sp
            JOIN "public"."document_versions" dv ON dv."id" = sp."document_version_id"
            JOIN "public"."documents" d ON d."id" = dv."document_id"
            WHERE sp."signer_id" = ${userId}::uuid
              AND sp."deleted_at" IS NULL
              AND d."deleted_at" IS NULL

            UNION ALL

            SELECT
              sg."id" AS "id",
              'GROUP'::text AS "type",
              COALESCE(d."title", 'Unknown Document') AS "documentTitle",
              sg."signed_at" AS "signedAt",
              sg."ip_address" AS "ipAddress"
            FROM "public"."signatures_group" sg
            JOIN "public"."document_versions" dv ON dv."id" = sg."document_version_id"
            JOIN "public"."documents" d ON d."id" = dv."document_id"
            WHERE sg."signer_id" = ${userId}::uuid
              AND sg."deleted_at" IS NULL
              AND d."deleted_at" IS NULL

            UNION ALL

            SELECT
              ps."id" AS "id",
              'PACKAGE'::text AS "type",
              COALESCE(d."title", 'Unknown Document') AS "documentTitle",
              COALESCE(ps."signed_at", ps."created_at") AS "signedAt",
              ps."ip_address" AS "ipAddress"
            FROM "public"."package_signatures" ps
            JOIN "public"."package_documents" pd ON pd."id" = ps."package_document_id"
            JOIN "public"."signing_packages" spkg ON spkg."id" = pd."package_id"
            JOIN "public"."document_versions" dv ON dv."id" = pd."doc_version_id"
            JOIN "public"."documents" d ON d."id" = dv."document_id"
            WHERE ps."signer_id" = ${userId}::uuid
              AND spkg."deleted_at" IS NULL
              AND d."deleted_at" IS NULL
          ) h
          ORDER BY h."signedAt" DESC NULLS LAST, h."id" DESC
          LIMIT ${safeLimit}
          OFFSET ${offset}
        `,
        this.prisma.$queryRaw`
          SELECT (
            (
              SELECT COUNT(*)::int
              FROM "public"."signatures_personal" sp
              JOIN "public"."document_versions" dv ON dv."id" = sp."document_version_id"
              JOIN "public"."documents" d ON d."id" = dv."document_id"
              WHERE sp."signer_id" = ${userId}::uuid
                AND sp."deleted_at" IS NULL
                AND d."deleted_at" IS NULL
            ) +
            (
              SELECT COUNT(*)::int
              FROM "public"."signatures_group" sg
              JOIN "public"."document_versions" dv ON dv."id" = sg."document_version_id"
              JOIN "public"."documents" d ON d."id" = dv."document_id"
              WHERE sg."signer_id" = ${userId}::uuid
                AND sg."deleted_at" IS NULL
                AND d."deleted_at" IS NULL
            ) +
            (
              SELECT COUNT(*)::int
              FROM "public"."package_signatures" ps
              JOIN "public"."package_documents" pd ON pd."id" = ps."package_document_id"
              JOIN "public"."signing_packages" spkg ON spkg."id" = pd."package_id"
              JOIN "public"."document_versions" dv ON dv."id" = pd."doc_version_id"
              JOIN "public"."documents" d ON d."id" = dv."document_id"
              WHERE ps."signer_id" = ${userId}::uuid
                AND spkg."deleted_at" IS NULL
                AND d."deleted_at" IS NULL
            )
          )::int AS "total"
        `,
      ]);

      return {
        data: rows,
        total: Number(countRows?.[0]?.total) || 0,
      };
    } catch (error) {
      if (error instanceof CommonError) throw error;
      throw CommonError.DatabaseError(`Gagal mengambil history terpaginasi: ${error.message}`);
    }
  }
}
