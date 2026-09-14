// scripts/test_t05_google_auth.js
import 'dotenv/config';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { getPrisma } from '../src/config/prismaClient.js';
import { applySoftDeleteExtension } from '../src/infrastructure/prisma/softDeleteMiddleware.js';
import PrismaAuthRepository from '../src/repository/prisma/PrismaAuthRepository.js';

const basePrisma = getPrisma();
const prisma = applySoftDeleteExtension(basePrisma);
const authRepo = new PrismaAuthRepository(prisma);

const uniqueSuffix = Date.now();
const GOOGLE_ID_NEW = `google-sub-${uniqueSuffix}-1`;
const GOOGLE_ID_EXISTING = `google-sub-${uniqueSuffix}-2`;
const GOOGLE_ID_SUSPENDED = `google-sub-${uniqueSuffix}-3`;
const GOOGLE_ID_DELETED = `google-sub-${uniqueSuffix}-4`;
const GOOGLE_ID_CONFLICT = `google-sub-${uniqueSuffix}-5`;

const EMAIL_NEW = `guser.new.${uniqueSuffix}@example.com`;
const EMAIL_EXISTING_LOCAL = `localuser.${uniqueSuffix}@example.com`;
const EMAIL_SUSPENDED = `gsuspended.${uniqueSuffix}@example.com`;
const EMAIL_DELETED = `gdeleted.${uniqueSuffix}@example.com`;

const createdUserIds = [];

async function runGoogleAuthTests() {
  console.log("\n=======================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-05: GOOGLE OAUTH REPOSITORY");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 7;

  // -------------------------------------------------------------
  // TEST 1: HAPPY PATH - Auto-Provisioning User Baru via Google
  // -------------------------------------------------------------
  try {
    console.log("▶ [TEST 1] Happy Path: Registrasi / Login otomatis pengguna baru via Google SSO...");
    const result = await authRepo.handleGoogleAuth(
      {
        googleId: GOOGLE_ID_NEW,
        email: EMAIL_NEW,
        name: "Google New User",
        picture: "https://lh3.googleusercontent.com/a/test-avatar-1",
      },
      { ip: "127.0.0.1", userAgent: "TestAgent/1.0" }
    );

    if (!result.session?.access_token || !result.session?.refresh_token) {
      throw new Error("Session tidak memuat token yang valid.");
    }
    if (result.user.email !== EMAIL_NEW || result.user.authProvider !== "google") {
      throw new Error("Data user yang dikembalikan tidak sesuai.");
    }

    // Verifikasi di basis data
    const dbUser = await basePrisma.user.findUnique({ where: { email: EMAIL_NEW } });
    if (!dbUser) throw new Error("User tidak tersimpan di database.");
    createdUserIds.push(dbUser.id);

    if (dbUser.googleId !== GOOGLE_ID_NEW) throw new Error("googleId di database tidak cocok.");
    if (dbUser.password !== null) throw new Error("Password pengguna SSO harus null.");
    if (dbUser.isVerified !== true) throw new Error("isVerified pengguna Google harus true.");
    if (dbUser.userStatus !== "ACTIVE") throw new Error("userStatus pengguna Google harus ACTIVE.");
    if (!dbUser.lastLoginAt) throw new Error("lastLoginAt tidak tercatat.");

    console.log("  ✅ SUCCESS: Auto-provisioning user baru sukses!");
    console.log(`     - ID             : ${dbUser.id}`);
    console.log(`     - Email          : ${dbUser.email}`);
    console.log(`     - Google ID      : ${dbUser.googleId}`);
    console.log(`     - Auth Provider  : ${dbUser.authProvider}`);
    console.log(`     - Is Verified    : ${dbUser.isVerified}`);
    console.log(`     - Last Login At  : ${dbUser.lastLoginAt.toISOString()}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: HAPPY PATH - Login Ulang User Google yang Sudah Ada
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] Happy Path: Login ulang user Google yang sudah terdaftar...");
    const result = await authRepo.handleGoogleAuth(
      {
        googleId: GOOGLE_ID_NEW,
        email: EMAIL_NEW,
        name: "Google New User (Updated Name)",
      },
      { ip: "127.0.0.1", userAgent: "TestAgent/1.0" }
    );

    if (!result.session?.access_token) {
      throw new Error("Gagal menerbitkan session saat login ulang.");
    }

    const count = await basePrisma.user.count({ where: { email: EMAIL_NEW } });
    if (count !== 1) throw new Error("Terjadi duplikasi user di database!");

    console.log("  ✅ SUCCESS: Login ulang user Google berhasil tanpa duplikasi akun.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 2]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 3: HAPPY PATH - Account Linking (User Lokal -> Google SSO)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 3] Happy Path: Menautkan akun lokal yang sudah ada ke Google SSO...");
    // 1. Buat user lokal manual
    const localUserId = crypto.randomUUID();
    const hashedPassword = await bcrypt.hash("OldPassword123!", 10);
    await basePrisma.user.create({
      data: {
        id: localUserId,
        email: EMAIL_EXISTING_LOCAL,
        name: "Local Registered User",
        password: hashedPassword,
        authProvider: "local",
        isVerified: false, // awalnya belum verifikasi
        userStatus: "ACTIVE",
      },
    });
    createdUserIds.push(localUserId);

    // 2. Login via Google dengan email yang sama
    const linkResult = await authRepo.handleGoogleAuth(
      {
        googleId: GOOGLE_ID_EXISTING,
        email: EMAIL_EXISTING_LOCAL,
        name: "Local User Now Google",
        picture: "https://lh3.googleusercontent.com/a/test-avatar-2",
      },
      { ip: "127.0.0.1", userAgent: "TestAgent/1.0" }
    );

    if (!linkResult.session?.access_token) {
      throw new Error("Gagal login saat menautkan akun.");
    }

    const linkedUser = await basePrisma.user.findUnique({ where: { id: localUserId } });
    if (linkedUser.googleId !== GOOGLE_ID_EXISTING) {
      throw new Error("googleId gagal ditautkan ke akun lokal.");
    }
    if (linkedUser.isVerified !== true) {
      throw new Error("isVerified tidak berubah menjadi true setelah login Google.");
    }

    console.log("  ✅ SUCCESS: Account linking sukses! Akun lokal otomatis terhubung ke Google ID.");
    console.log(`     - User ID       : ${linkedUser.id}`);
    console.log(`     - Linked Google : ${linkedUser.googleId}`);
    console.log(`     - Verified      : ${linkedUser.isVerified}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 3]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 4: NEGATIVE PATH 1 - Akun Google SUSPENDED Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 4] Negative Path: Login akun Google yang berstatus SUSPENDED...");
    const suspendedId = crypto.randomUUID();
    await basePrisma.user.create({
      data: {
        id: suspendedId,
        email: EMAIL_SUSPENDED,
        name: "Suspended Google User",
        googleId: GOOGLE_ID_SUSPENDED,
        authProvider: "google",
        userStatus: "SUSPENDED",
        isVerified: true,
      },
    });
    createdUserIds.push(suspendedId);

    await authRepo.handleGoogleAuth(
      { googleId: GOOGLE_ID_SUSPENDED, email: EMAIL_SUSPENDED },
      { ip: "127.0.0.1" }
    );
    console.error("  ❌ FAILED [TEST 4]: Akun Google suspended lolos login (seharusnya diblokir)!");
  } catch (err) {
    if (err.message.includes("di-suspend") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Akun Google suspended berhasil diblokir: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 4] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 5: NEGATIVE PATH 2 - Akun Google SOFT-DELETED Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 5] Negative Path: Login akun Google yang telah di-soft delete...");
    const deletedId = crypto.randomUUID();
    await basePrisma.user.create({
      data: {
        id: deletedId,
        email: EMAIL_DELETED,
        name: "Deleted Google User",
        googleId: GOOGLE_ID_DELETED,
        authProvider: "google",
        userStatus: "ACTIVE",
        isVerified: true,
        deletedAt: new Date(), // Soft deleted
      },
    });
    createdUserIds.push(deletedId);

    await authRepo.handleGoogleAuth(
      { googleId: GOOGLE_ID_DELETED, email: EMAIL_DELETED },
      { ip: "127.0.0.1" }
    );
    console.error("  ❌ FAILED [TEST 5]: Akun Google soft-deleted lolos login (seharusnya diblokir)!");
  } catch (err) {
    if (err.message.includes("dinonaktifkan") || err.message.includes("dihapus") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Akun Google soft-deleted berhasil diblokir: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 5] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 6: NEGATIVE PATH 3 - Validasi Input Google Profile Tidak Lengkap
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 6] Negative Path: Input profil Google tanpa googleId atau email...");
    await authRepo.handleGoogleAuth({ email: "invalid@example.com" }); // Tanpa googleId
    console.error("  ❌ FAILED [TEST 6]: Input tanpa googleId berhasil diproses!");
  } catch (err) {
    if (err.message.includes("tidak valid") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Profil tidak lengkap ditolak: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 6] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 7: NEGATIVE PATH 4 - Google ID Conflict / Mismatch
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 7] Negative Path: Email cocok tapi akun sudah terikat Google ID lain...");
    // Coba login dengan EMAIL_NEW tapi menggunakan GOOGLE_ID_CONFLICT yang berbeda
    await authRepo.handleGoogleAuth(
      { googleId: GOOGLE_ID_CONFLICT, email: EMAIL_NEW, name: "Attacker Impostor" },
      { ip: "127.0.0.1" }
    );
    console.error("  ❌ FAILED [TEST 7]: Percobaan hijack akun dengan Google ID berbeda berhasil!");
  } catch (err) {
    if (err.message.includes("berbeda") || err.message.includes("digunakan") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Upaya konflik Google ID berhasil digagalkan: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 7] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // CLEANUP TEST DATA
  // -------------------------------------------------------------
  console.log("\n🧹 Membersihkan data pengujian dari database...");
  try {
    for (const uid of createdUserIds) {
      await basePrisma.refreshToken.deleteMany({ where: { userId: uid } });
      await basePrisma.user.deleteMany({ where: { id: uid } });
    }
    console.log("  ✅ Basis data bersih dari data pengujian Google Auth.");
  } catch (cleanupErr) {
    console.warn("  ⚠️  Pembersihan parsial:", cleanupErr.message);
  }

  console.log("\n=======================================================");
  console.log(`📊 HASIL PENGUJIAN TASK T-05: ${passedCount}/${totalTests} TESTS LOLOS`);
  console.log("=======================================================\n");

  if (passedCount === totalTests) {
    console.log("🎉 SEMUA PENGUJIAN TASK T-05 (GOOGLE AUTH REPOSITORY) LULUS!");
  } else {
    throw new Error(`Ada ${totalTests - passedCount} pengujian yang gagal.`);
  }
}

runGoogleAuthTests()
  .catch((err) => {
    console.error("Critical Failure:", err.message);
    process.exit(1);
  })
  .finally(async () => {
    await basePrisma.$disconnect();
    process.exit(0);
  });
