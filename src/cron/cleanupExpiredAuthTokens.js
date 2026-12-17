const VERIFICATION_RETENTION_MS = 24 * 60 * 60 * 1000;
const REVOKED_REFRESH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Membersihkan token autentikasi yang sudah tidak berguna agar tabel
 * verification_tokens dan refresh_tokens tidak tumbuh tanpa batas.
 *
 * Token yang sudah dipakai tetap disimpan sebentar untuk investigasi,
 * lalu dihapus setelah masa retensi.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 */
export const cleanupExpiredAuthTokens = async (prisma) => {
  if (!prisma) return { verificationTokens: 0, refreshTokens: 0 };

  const now = new Date();
  const verificationCutoff = new Date(now.getTime() - VERIFICATION_RETENTION_MS);
  const revokedCutoff = new Date(now.getTime() - REVOKED_REFRESH_RETENTION_MS);

  const [verificationTokens, refreshTokens] = await Promise.all([
    prisma.verificationToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          { isUsed: true, createdAt: { lt: verificationCutoff } },
        ],
      },
    }),
    prisma.refreshToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          { isRevoked: true, revokedAt: { lt: revokedCutoff } },
        ],
      },
    }),
  ]);

  return {
    verificationTokens: verificationTokens.count,
    refreshTokens: refreshTokens.count,
  };
};

export default cleanupExpiredAuthTokens;
