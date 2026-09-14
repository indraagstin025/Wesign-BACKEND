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
        async delete({ model, operation, args, query }) {
          // Intercept delete → soft delete (set deletedAt)
          return prisma.document.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ model, operation, args, query }) {
          return prisma.document.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
      },
      signatureGroup: {
        async delete({ model, operation, args, query }) {
          return prisma.signatureGroup.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ model, operation, args, query }) {
          return prisma.signatureGroup.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
      },
      signaturePersonal: {
        async delete({ model, operation, args, query }) {
          return prisma.signaturePersonal.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ model, operation, args, query }) {
          return prisma.signaturePersonal.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
      },
      signingPackage: {
        async delete({ model, operation, args, query }) {
          return prisma.signingPackage.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ model, operation, args, query }) {
          return prisma.signingPackage.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
      },
      user: {
        async delete({ model, operation, args, query }) {
          return prisma.user.update({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ model, operation, args, query }) {
          return prisma.user.updateMany({
            where: args.where,
            data: { deletedAt: new Date() },
          });
        },
        async findFirst({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async findMany({ model, operation, args, query }) {
          if (!args.where) args.where = {};
          if (args.where.deletedAt === undefined) {
            args.where.deletedAt = null;
          }
          return query(args);
        },
        async count({ model, operation, args, query }) {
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
