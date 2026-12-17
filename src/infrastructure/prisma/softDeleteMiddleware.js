/**
 * @module softDeleteMiddleware
 * @description Prisma Client Extension yang mengubah behavior delete menjadi soft delete
 * untuk model-model tertentu (Document, SignatureGroup, SignaturePersonal, SigningPackage, User).
 *
 * Prisma v6 menggunakan `$extends` (bukan `$use` yang sudah dihapus).
 *
 * Behavior:
 * - `delete` → `update { deletedAt: new Date() }` (soft delete)
 * - `deleteMany` → `updateMany { deletedAt: new Date() }` (soft delete batch)
 * - `findFirst/findMany/count` → auto-add `deletedAt: null` filter
 * - `findUnique/findUniqueOrThrow` (untuk document, signatureGroup, signaturePersonal,
 *   signingPackage) → dialihkan ke `findFirst`/`findFirstOrThrow` dengan `deletedAt: null`
 *   bila `where.deletedAt` tidak diset eksplisit (menutup celah bypass soft-delete H-01/H-02).
 *   Model `user` dibiarkan mengecek `deletedAt` secara eksplisit di authMiddleware & authRepo
 *   agar error akun terhapus dan deteksi kolisi email unik tetap akurat.
 *
 * Bypass: set `where: { deletedAt: { not: null } }` untuk melihat trash.
 */

function createSoftDeleteHandlers(prisma, modelName, { filterFindUnique = false } = {}) {
  const withNotDeleted = (args = {}) => {
    const nextArgs = { ...args, where: { ...(args.where || {}) } };
    if (nextArgs.where.deletedAt === undefined) {
      nextArgs.where.deletedAt = null;
    }
    return nextArgs;
  };

  const handlers = {
    async delete({ args }) {
      return prisma[modelName].update({
        where: args.where,
        data: { deletedAt: new Date() },
      });
    },
    async deleteMany({ args }) {
      return prisma[modelName].updateMany({
        where: args.where,
        data: { deletedAt: new Date() },
      });
    },
    async findFirst({ args, query }) {
      return query(withNotDeleted(args));
    },
    async findMany({ args, query }) {
      return query(withNotDeleted(args));
    },
    async count({ args, query }) {
      return query(withNotDeleted(args));
    },
  };

  if (filterFindUnique) {
    handlers.findUnique = async ({ args, query }) => {
      if (args?.where?.deletedAt !== undefined) {
        return query(args);
      }
      return prisma[modelName].findFirst(withNotDeleted(args));
    };

    handlers.findUniqueOrThrow = async ({ args, query }) => {
      if (args?.where?.deletedAt !== undefined) {
        return query(args);
      }
      return prisma[modelName].findFirstOrThrow(withNotDeleted(args));
    };
  }

  return handlers;
}

/**
 * Menerapkan soft delete extension ke Prisma Client instance.
 * @param {import('@prisma/client').PrismaClient} prisma - Base Prisma Client
 * @returns Extended Prisma Client dengan soft delete behavior
 */
export function applySoftDeleteExtension(prisma) {
  return prisma.$extends({
    name: 'softDelete',
    query: {
      document: createSoftDeleteHandlers(prisma, 'document', { filterFindUnique: true }),
      signatureGroup: createSoftDeleteHandlers(prisma, 'signatureGroup', { filterFindUnique: true }),
      signaturePersonal: createSoftDeleteHandlers(prisma, 'signaturePersonal', { filterFindUnique: true }),
      signingPackage: createSoftDeleteHandlers(prisma, 'signingPackage', { filterFindUnique: true }),
      user: createSoftDeleteHandlers(prisma, 'user', { filterFindUnique: false }),
    },
  });
}
