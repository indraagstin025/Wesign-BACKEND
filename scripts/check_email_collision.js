import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const isApply = process.argv.includes("--apply");
  console.log(`=== PEMERIKSAAN COLLISION CASING EMAIL [MODE: ${isApply ? "APPLY" : "DRY-RUN (READ-ONLY)"}] ===`);

  const users = await prisma.user.findMany({
    select: { id: true, email: true },
  });

  console.log(`Total user terdaftar yang diperiksa: ${users.length}`);

  const lowerMap = new Map();
  const collisions = [];
  const needsLower = [];

  for (const user of users) {
    const raw = user.email || "";
    const lower = raw.trim().toLowerCase();
    if (raw !== lower) {
      needsLower.push({ id: user.id, lower });
    }

    if (lowerMap.has(lower)) {
      collisions.push({
        emailHashId: lower.slice(0, 3) + "***@" + (lower.split("@")[1] || ""),
        userId1: lowerMap.get(lower).id,
        userId2: user.id,
      });
    } else {
      lowerMap.set(lower, user);
    }
  }

  if (collisions.length > 0) {
    console.error(`⚠️ DITEMUKAN ${collisions.length} COLLISION CASING EMAIL DI DATABASE:`);
    console.table(collisions);
    console.error("Proses dihentikan. Collision harus diselesaikan secara manual terlebih dahulu.");
    process.exit(1);
  } else {
    console.log("✅ Tidak ada collision casing email ditemukan (0 collision).");
  }

  if (needsLower.length > 0) {
    console.log(`Ditemukan ${needsLower.length} akun yang belum berformat lowercase.`);
    if (isApply) {
      console.log("Menjalankan migrasi pembaruan data dalam transaksi database atomik...");
      await prisma.$transaction(
        needsLower.map((item) =>
          prisma.user.update({
            where: { id: item.id },
            data: { email: item.lower },
          })
        )
      );
      console.log(`✅ Sukses: ${needsLower.length} user telah dinormalisasi dalam transaksi.`);
    } else {
      console.log("ℹ️ Mode DRY-RUN aktif: Tidak ada data yang diubah di database.");
      console.log("Gunakan flag '--apply' jika ingin mengeksekusi perubahan data.");
    }
  } else {
    console.log("✅ Seluruh email di database sudah berformat lowercase.");
  }
}

main()
  .catch((e) => {
    console.error("Gagal memeriksa database:", e.message);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
