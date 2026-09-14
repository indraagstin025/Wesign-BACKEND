// scripts/test_t04_auth_soft_delete.js
import 'dotenv/config';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { getPrisma } from '../src/config/prismaClient.js';
import { applySoftDeleteExtension } from '../src/infrastructure/prisma/softDeleteMiddleware.js';
import PrismaAuthRepository from '../src/repository/prisma/PrismaAuthRepository.js';

const basePrisma = getPrisma();
const prisma = applySoftDeleteExtension(basePrisma);
const authRepo = new PrismaAuthRepository(prisma);

const TEST_EMAIL_HAPPY = `test.happy.${Date.now()}@example.com`;
const TEST_EMAIL_SUSPENDED = `test.suspended.${Date.now()}@example.com`;
const TEST_PASSWORD = "Password123!@#";

let happyUserId = null;
let suspendedUserId = null;
let happyRefreshToken = null;

async function runTests() {
  console.log("\n=======================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-04: AUTH & SOFT DELETE");
  console.log("=======================================================\n");

  const hashedPassword = await bcrypt.hash(TEST_PASSWORD, 10);

  // Setup User 1: Happy Path User
  happyUserId = crypto.randomUUID();
  await basePrisma.user.create({
    data: {
      id: happyUserId,
      email: TEST_EMAIL_HAPPY,
      name: "Happy User Test",
      password: hashedPassword,
      userStatus: "ACTIVE",
      isVerified: true,
      deletedAt: null,
      lastLoginAt: null,
    },
  });

  // Setup User 2: Suspended User
  suspendedUserId = crypto.randomUUID();
  await basePrisma.user.create({
    data: {
      id: suspendedUserId,
      email: TEST_EMAIL_SUSPENDED,
      name: "Suspended User Test",
      password: hashedPassword,
      userStatus: "SUSPENDED",
      isVerified: true,
      deletedAt: null,
      lastLoginAt: null,
    },
  });

  let passedCount = 0;
  let totalTests = 6;

  // -------------------------------------------------------------
  // TEST 1: HAPPY PATH - Login User Aktif & Update lastLoginAt
  // -------------------------------------------------------------
  try {
    console.log("▶ [TEST 1] Happy Path: Login akun aktif normal...");
    const loginResult = await authRepo.loginUser(TEST_EMAIL_HAPPY, TEST_PASSWORD, {
      ip: "127.0.0.1",
      userAgent: "TestAgent/1.0",
    });

    if (!loginResult.session?.access_token || !loginResult.session?.refresh_token) {
      throw new Error("Session tidak mengembalikan token yang valid.");
    }
    happyRefreshToken = loginResult.session.refresh_token;

    // Cek lastLoginAt di DB
    const dbUser = await basePrisma.user.findUnique({ where: { id: happyUserId } });
    if (!dbUser.lastLoginAt) {
      throw new Error("lastLoginAt tidak diperbarui di basis data.");
    }

    const timeDiffMs = Math.abs(Date.now() - new Date(dbUser.lastLoginAt).getTime());
    if (timeDiffMs > 15000) {
      throw new Error(`lastLoginAt timestamp tidak akurat (diff: ${timeDiffMs}ms).`);
    }

    console.log("  ✅ SUCCESS: Login berhasil, token terbit, dan lastLoginAt ter-update otomatis di DB!");
    console.log(`     - User ID       : ${dbUser.id}`);
    console.log(`     - Last Login At : ${dbUser.lastLoginAt.toISOString()}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: NEGATIVE PATH 1 - Akun Suspended Diblokir Login
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] Negative Path: Percobaan login akun SUSPENDED...");
    await authRepo.loginUser(TEST_EMAIL_SUSPENDED, TEST_PASSWORD, {
      ip: "127.0.0.1",
      userAgent: "TestAgent/1.0",
    });
    console.error("  ❌ FAILED [TEST 2]: Akun suspended lolos login (seharusnya diblokir)!");
  } catch (err) {
    if (err.message.includes("di-suspend") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Akun suspended berhasil ditolak dengan pesan: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 2] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 3: SOFT DELETE MIDDLEWARE - Intercept Delete -> Update deletedAt
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 3] Soft Delete Middleware: Menghapus user via Prisma Client...");
    // Panggil prisma.user.delete (seharusnya di-intercept menjadi soft delete)
    await prisma.user.delete({ where: { id: happyUserId } });

    // 1. Cek di level database fisik (raw): record masih ada tapi deletedAt terisi
    const rawUser = await basePrisma.user.findUnique({ where: { id: happyUserId } });
    if (!rawUser) {
      throw new Error("User terhapus permanen dari DB (soft delete middleware gagal meng-intercept delete)!");
    }
    if (!rawUser.deletedAt) {
      throw new Error("Kolom deletedAt masih NULL setelah dipanggil prisma.user.delete!");
    }

    // 2. Cek query findFirst via extended prisma: harus otomatis null (auto-filtered)
    const filteredUser = await prisma.user.findFirst({ where: { id: happyUserId } });
    if (filteredUser !== null) {
      throw new Error("prisma.user.findFirst masih menampilkan user yang sudah di-soft-delete!");
    }

    console.log("  ✅ SUCCESS: Soft delete middleware bekerja sempurna!");
    console.log(`     - Record fisik tetap ada di DB (deletedAt: ${rawUser.deletedAt.toISOString()})`);
    console.log("     - Query prisma.user.findFirst otomatis memfilter user tersebut (hasil: null)");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 3]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 4: NEGATIVE PATH 2 - Akun Soft-Deleted Diblokir Login
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 4] Negative Path: Percobaan login akun yang sudah di-soft-delete...");
    await authRepo.loginUser(TEST_EMAIL_HAPPY, TEST_PASSWORD, {
      ip: "127.0.0.1",
      userAgent: "TestAgent/1.0",
    });
    console.error("  ❌ FAILED [TEST 4]: Akun soft-deleted lolos login (seharusnya diblokir)!");
  } catch (err) {
    if (err.message.includes("dinonaktifkan") || err.message.includes("dihapus") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Akun soft-deleted berhasil diblokir dengan pesan: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 4] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 5: NEGATIVE PATH 3 - Refresh Token untuk Akun Soft-Deleted Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 5] Negative Path: Refresh token untuk akun yang sudah di-soft-delete...");
    if (!happyRefreshToken) {
      throw new Error("Token refresh tidak tersedia dari Test 1.");
    }
    await authRepo.refreshToken(happyRefreshToken, {
      ip: "127.0.0.1",
      userAgent: "TestAgent/1.0",
    });
    console.error("  ❌ FAILED [TEST 5]: Refresh token akun soft-deleted berhasil di-rotasi (seharusnya ditolak)!");
  } catch (err) {
    if (err.message.includes("dinonaktifkan") || err.message.includes("tidak ditemukan") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Refresh token akun soft-deleted berhasil ditolak: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 5] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 6: NEGATIVE PATH 4 - Registrasi dengan Email Akun Soft-Deleted Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 6] Negative Path: Percobaan registrasi dengan email akun soft-deleted...");
    await authRepo.registerUser(TEST_EMAIL_HAPPY, "AnotherPass123!@#", { name: "Impostor User" });
    console.error("  ❌ FAILED [TEST 6]: Registrasi akun dengan email soft-deleted berhasil (seharusnya ditolak)!");
  } catch (err) {
    if (err.message.includes("dinonaktifkan") || err.message.includes("Hubungi admin") || err.statusCode === 409) {
      console.log(`  ✅ SUCCESS: Registrasi email soft-deleted berhasil ditolak: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 6] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // CLEANUP TEST DATA
  // -------------------------------------------------------------
  console.log("\n🧹 Membersihkan data pengujian dari database...");
  try {
    if (happyUserId) {
      await basePrisma.refreshToken.deleteMany({ where: { userId: happyUserId } });
      await basePrisma.user.deleteMany({ where: { id: happyUserId } });
    }
    if (suspendedUserId) {
      await basePrisma.user.deleteMany({ where: { id: suspendedUserId } });
    }
    console.log("  ✅ Database bersih dari data pengujian.");
  } catch (cleanupErr) {
    console.warn("  ⚠️  Pembersihan parsial:", cleanupErr.message);
  }

  console.log("\n=======================================================");
  console.log(`📊 HASIL PENGUJIAN TASK T-04: ${passedCount}/${totalTests} TESTS LOLOS`);
  console.log("=======================================================\n");

  if (passedCount === totalTests) {
    console.log("🎉 SEMUA PENGUJIAN HAPPY PATH & NEGATIVE PATH TASK T-04 LULUS!");
  } else {
    throw new Error(`Ada ${totalTests - passedCount} pengujian yang gagal.`);
  }
}

runTests()
  .catch((err) => {
    console.error("Critical Test Failure:", err.message);
    process.exit(1);
  })
  .finally(async () => {
    await basePrisma.$disconnect();
    process.exit(0);
  });
