import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

import { PrismaHistoryRepository } from "../src/repository/prisma/PrismaHistoryRepository.js";

async function run() {
  console.log("Menjalankan test PrismaHistoryRepository orderBy NULLS LAST...");
  try {
    const historyRepo = new PrismaHistoryRepository(prisma);
    const fakeUserId = "00000000-0000-0000-0000-000000000000";

    const personalRes = await historyRepo.findPersonalSignatures(fakeUserId);
    console.log("✅ [PASS] findPersonalSignatures berhasil dieksekusi tanpa error:", personalRes);

    const groupRes = await historyRepo.findGroupSignatures(fakeUserId);
    console.log("✅ [PASS] findGroupSignatures berhasil dieksekusi tanpa error:", groupRes);

  } catch (err) {
    console.error("❌ [FAIL] Query Prisma gagal:", err);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

run();
