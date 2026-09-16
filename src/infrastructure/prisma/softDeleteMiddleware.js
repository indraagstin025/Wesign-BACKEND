/**
 * @module softDeleteMiddleware
 * @description Prisma Client Extension yang mengubah behavior delete menjadi soft delete
 * untuk model-model tertentu (Document, SignatureGroup, SignaturePersonal, SigningPackage).
 *
 * Prisma v6 menggunakan `$extends` (bukan `$use` yang sudah dihapus).
 *
 * Behavior:
 * - `delete` → `update { deletedAt: new Date() }` (soft delete)
 * - `deleteMany` → `updateMany { deletedAt: new Date() }` (soft delete batch)
 * - `findFirst/findMany/count` → auto-add `deletedAt: null` filter
 * - `findUnique` → TIDAK di-filter (karena where hanya support unique fields)
 *
 * Bypass: set `where: { deletedAt: { not: null } }` untuk melihat trash.
 */

/**
 * Menerapkan soft delete extension ke Prisma Client instance.
 * @param {import('@prisma/client').PrismaClient} prisma - Base Prisma Client
 * @returns Extended Prisma Client dengan soft delete behavior
 */
export function applySoftDeleteExtension(prisma) {
  return prisma.$extends({
    name: 'softDelete',
    query: {
      document: {
        async delete({ args }) {
          // Intercept delete → soft delete (set deletedAt)
          return prisma.document.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ args }) {
          return prisma.document.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
      },
      signatureGroup: {
        async delete({ args }) {
          return prisma.signatureGroup.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ args }) {
          return prisma.signatureGroup.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
      },
      signaturePersonal: {
        async delete({ args }) {
          return prisma.signaturePersonal.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ args }) {
          return prisma.signaturePersonal.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
      },
      signingPackage: {
        async delete({ args }) {
          return prisma.signingPackage.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ args }) {
          return prisma.signingPackage.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
      },
      user: {
        async delete({ args }) {
          return prisma.user.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ args }) {
          return prisma.user.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
      },
    },
  });
}
