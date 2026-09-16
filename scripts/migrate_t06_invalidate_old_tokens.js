import { getPrisma } from '../src/config/prismaClient.js';

async function main() {
  const args = process.argv.slice(2);
  const isApply = args.includes('--apply');
  const beforeIndex = args.indexOf('--before');
  const cutoffDateStr = beforeIndex !== -1 ? args[beforeIndex + 1] : null;

  if (!cutoffDateStr) {
    console.error("❌ Argumen --before <timestamp> wajib disertakan.");
    console.error("Contoh: node scripts/migrate_t06_invalidate_old_tokens.js --before 2026-09-15T00:00:00Z [--apply]");
    process.exit(1);
  }

  const cutoffDate = new Date(cutoffDateStr);
  if (isNaN(cutoffDate.getTime())) {
    console.error("❌ Format tanggal --before tidak valid.");
    process.exit(1);
  }

  if (cutoffDate > new Date()) {
    console.error("❌ Tanggal --before tidak boleh berada di masa depan.");
    process.exit(1);
  }

  const prisma = getPrisma();
  console.log(`Migrasi Fase 2: Invalidate old plaintext VerificationTokens sebelum ${cutoffDate.toISOString()}...`);
  console.log(`Mode: ${isApply ? "APPLY (Melakukan perubahan)" : "DRY-RUN (Tidak ada perubahan)"}`);

  if (isApply) {
    const result = await prisma.verificationToken.updateMany({
      where: {
        isUsed: false,
        createdAt: { lt: cutoffDate }
      },
      data: {
        isUsed: true,
      }
    });
    console.log(`✅ Berhasil meng-invalidate ${result.count} token lama yang masih aktif.`);
    console.log("Catatan: Pengguna yang masih memiliki token/link lama yang belum dipakai harus memintanya kembali.");
  } else {
    const count = await prisma.verificationToken.count({
      where: {
        isUsed: false,
        createdAt: { lt: cutoffDate }
      }
    });
    console.log(`ℹ️ Terdapat ${count} token lama yang akan di-invalidate jika menggunakan --apply.`);
  }
  
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("Terjadi kesalahan:", err);
  process.exit(1);
});
