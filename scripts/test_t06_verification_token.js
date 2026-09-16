// scripts/test_t06_verification_token.js
import 'dotenv/config';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { getPrisma } from '../src/config/prismaClient.js';
import { applySoftDeleteExtension } from '../src/infrastructure/prisma/softDeleteMiddleware.js';
import PrismaAuthRepository from '../src/repository/prisma/PrismaAuthRepository.js';

const basePrisma = getPrisma();
const prisma = applySoftDeleteExtension(basePrisma);
const authRepo = new PrismaAuthRepository(prisma);

const uniqueSuffix = Date.now();
const EMAIL_TEST = `vt_user_${uniqueSuffix}@example.com`;
const INITIAL_PASSWORD = "InitialPassword123!@#";
const NEW_PASSWORD = "NewUpdatedPassword123!@#";

let testUserId = null;
const createdUserIds = [];

async function runVerificationTokenTests() {
  console.log("\n=======================================================");
  console.log("ðŸ§ª MENJALANKAN TEST TASK T-06: VERIFICATION TOKEN & ANTI-REPLAY");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 11;

  // Setup User untuk testing
  testUserId = crypto.randomUUID();
  createdUserIds.push(testUserId);
  const hashedPassword = await bcrypt.hash(INITIAL_PASSWORD, 10);

  await basePrisma.user.create({
    data: {
      id: testUserId,
      email: EMAIL_TEST,
      name: "Verification Token Tester",
      password: hashedPassword,
      userStatus: "ACTIVE",
      isVerified: false,
      deletedAt: null,
    },
  });

  // -------------------------------------------------------------
  // TEST 1: HAPPY PATH - Pembuatan Token (Hex Token & 6-Digit OTP)
  // -------------------------------------------------------------
  let emailTokenRecord;
  let otpTokenRecord;
  try {
    console.log("â–¶ [TEST 1] Happy Path: Pembuatan token verifikasi hex & OTP numerik...");
    emailTokenRecord = await authRepo.createVerificationToken(testUserId, "EMAIL_VERIFICATION", { expiresInSeconds: 600 });
    otpTokenRecord = await authRepo.createVerificationToken(testUserId, "OTP_WHATSAPP", { expiresInSeconds: 300, isOtp: true });

    if (!emailTokenRecord?.token || emailTokenRecord.token.length < 32) {
      throw new Error("Token hex EMAIL_VERIFICATION tidak valid.");
    }
    if (!otpTokenRecord?.token || !/^\d{6}$/.test(otpTokenRecord.token)) {
      throw new Error("OTP numerik tidak berformat 6 digit angka.");
    }
    if (emailTokenRecord.isUsed !== false || otpTokenRecord.isUsed !== false) {
      throw new Error("Token baru harus berstatus isUsed: false.");
    }

    console.log("  âœ… SUCCESS: Token berhasil dibuat di database!");
    passedCount++;
  } catch (err) {
    console.error("  âŒ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: HAPPY PATH - Verifikasi & Konsumsi Token (Anti-Replay)
  // -------------------------------------------------------------
  try {
    console.log("\nâ–¶ [TEST 2] Happy Path: Verifikasi dan konsumsi token (status becomes isUsed: true)...");
    const result = await authRepo.verifyAndConsumeToken(emailTokenRecord.token, "EMAIL_VERIFICATION");

    if (!result?.token?.isUsed) {
      throw new Error("Token tidak bertransformasi menjadi isUsed: true setelah dikonsumsi.");
    }
    if (result.user.id !== testUserId) {
      throw new Error("User pemilik token tidak cocok.");
    }

    // Cek fisik di basis data
    const dbToken = await basePrisma.verificationToken.findUnique({ where: { id: result.token.id } });
    if (!dbToken || !dbToken.isUsed) {
      throw new Error("Kolom is_used di PostgreSQL belum bernilai true.");
    }

    console.log("  âœ… SUCCESS: Token berhasil dikonsumsi dan status isUsed di database terisi true.");
    passedCount++;
  } catch (err) {
    console.error("  âŒ FAILED [TEST 2]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 3: NEGATIVE PATH 1 - Anti-Replay: Token Bekas Pakai Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\nâ–¶ [TEST 3] Negative Path: Percobaan menggunakan kembali token yang sudah dikonsumsi (Anti-Replay)...");
    await authRepo.verifyAndConsumeToken(emailTokenRecord.token, "EMAIL_VERIFICATION");
    console.error("  âŒ FAILED [TEST 3]: Token bekas pakai berhasil dikonsumsi kembali (Replay Attack rentan)!");
  } catch (err) {
    if (err.message.includes("pernah digunakan") || err.message.includes("anti-replay") || err.statusCode === 401) {
      console.log(`  âœ… SUCCESS: Serangan Replay dicegah dengan pesan: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  âŒ FAILED [TEST 3] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 4: NEGATIVE PATH 2 - Penolakan Token Kedaluwarsa (Expired Token)
  // -------------------------------------------------------------
  try {
    console.log("\nâ–¶ [TEST 4] Negative Path: Percobaan konsumsi token yang telah kedaluwarsa...");
    const expiredRecord = await authRepo.createVerificationToken(testUserId, "EMAIL_VERIFICATION", { expiresInSeconds: -60 });
    await authRepo.verifyAndConsumeToken(expiredRecord.token, "EMAIL_VERIFICATION");
    console.error("  âŒ FAILED [TEST 4]: Token kedaluwarsa berhasil dikonsumsi!");
  } catch (err) {
    if (err.message.includes("kedaluwarsa") || err.statusCode === 401) {
      console.log(`  âœ… SUCCESS: Token kedaluwarsa ditolak dengan pesan: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  âŒ FAILED [TEST 4] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 5: NEGATIVE PATH 3 - Penolakan Token dengan Tipe Mismatch
  // -------------------------------------------------------------
  try {
    console.log("\nâ–¶ [TEST 5] Negative Path: Token PASSWORD_RESET dikonsumsi sebagai EMAIL_VERIFICATION...");
    const resetTokenRecord = await authRepo.createVerificationToken(testUserId, "PASSWORD_RESET", { expiresInSeconds: 600 });
    await authRepo.verifyAndConsumeToken(resetTokenRecord.token, "EMAIL_VERIFICATION"); // Harusnya PASSWORD_RESET
    console.error("  âŒ FAILED [TEST 5]: Token tipe tidak cocok berhasil lolos!");
  } catch (err) {
    if (err.message.includes("tidak valid") || err.message.includes("tidak sesuai") || err.statusCode === 401) {
      console.log(`  âœ… SUCCESS: Mismatch tipe token ditolak: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  âŒ FAILED [TEST 5] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 6: HAPPY PATH - End-to-End Forgot Password & Reset Password
  // -------------------------------------------------------------
  let generatedResetToken;
  let generatedResetTokenId;
  try {
    console.log("\nâ–¶ [TEST 6] Happy Path: End-to-End Forgot Password & Reset Password dengan VerificationToken...");
    const dbResetToken = await authRepo.createVerificationToken(testUserId, "PASSWORD_RESET", { expiresInSeconds: 900 });

    if (!dbResetToken) {
      throw new Error("VerificationToken bertipe PASSWORD_RESET tidak terbentuk.");
    }
    generatedResetToken = dbResetToken.token;
    generatedResetTokenId = dbResetToken.id;

    // Reset password menggunakan token tersebut
    const resetResult = await authRepo.resetPassword(generatedResetToken, NEW_PASSWORD);
    if (!resetResult?.message?.includes("berhasil")) {
      throw new Error("Gagal mereset kata sandi.");
    }

    // Verifikasi password baru di DB
    const updatedUser = await basePrisma.user.findUnique({ where: { id: testUserId } });
    const isNewPassOk = await bcrypt.compare(NEW_PASSWORD, updatedUser.password);
    if (!isNewPassOk) throw new Error("Password di database tidak cocok dengan kata sandi baru.");

    // Verifikasi token telah berstatus isUsed: true
    const recheckToken = await basePrisma.verificationToken.findUnique({ where: { id: generatedResetTokenId } });
    if (!recheckToken.isUsed) throw new Error("Token reset password belum ditandai isUsed: true.");

    console.log("  âœ… SUCCESS: End-to-End reset password sukses dan token di-burn (single use)!");
    passedCount++;
  } catch (err) {
    console.error("  âŒ FAILED [TEST 6]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 7: NEGATIVE PATH 4 - Replay Attack pada Reset Password Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\nâ–¶ [TEST 7] Negative Path: Mencoba reset password kedua kali menggunakan token yang sama...");
    await authRepo.resetPassword(generatedResetToken, "ThirdPassword123!@#");
    console.error("  âŒ FAILED [TEST 7]: Replay attack pada reset password berhasil!");
  } catch (err) {
    if (err.message.includes("pernah digunakan") || err.message.includes("tidak valid") || err.statusCode === 401) {
      console.log(`  âœ… SUCCESS: Replay attack reset password dicegah: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  âŒ FAILED [TEST 7] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 8: HAPPY PATH - Backward Compatibility dengan JWT Legacy
  // -------------------------------------------------------------
  try {
    console.log("\nâ–¶ [TEST 8] Backward Compatibility: Verifikasi Email via JWT Token Legacy...");
    const legacyJwt = jwt.sign(
      { userId: testUserId, action: "verify_email" },
      process.env.RESET_TOKEN_SECRET || process.env.ACCESS_TOKEN_SECRET,
      { expiresIn: "15m" }
    );

    await authRepo.verifyEmail(legacyJwt);
    console.error("  ❌ FAILED [TEST 8]: Legacy JWT untuk verifyEmail masih berhasil lolos!");
  } catch (err) {
    if (err.message.includes("tidak valid") || err.message.includes("kedaluwarsa") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Legacy JWT Verify Email berhasil ditolak (fallback dihapus penuh): "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 8] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 9: CONCURRENCY - Race Condition Check
  // -------------------------------------------------------------
  try {
    console.log("\nâ–¶ [TEST 9] Concurrency: Dua request paralel mencoba mengonsumsi token yang sama...");
    const parallelToken = await authRepo.createVerificationToken(testUserId, "EMAIL_VERIFICATION", { expiresInSeconds: 600 });

    // Fire two promises simultaneously
    const results = await Promise.allSettled([
      authRepo.verifyAndConsumeToken(parallelToken.token, "EMAIL_VERIFICATION"),
      authRepo.verifyAndConsumeToken(parallelToken.token, "EMAIL_VERIFICATION")
    ]);

    const successes = results.filter(r => r.status === "fulfilled");
    const failures = results.filter(r => r.status === "rejected");

    if (successes.length === 1 && failures.length === 1) {
      console.log("  âœ… SUCCESS: Race condition dicegah. Hanya satu request paralel yang berhasil mengonsumsi token.");
      passedCount++;
    } else {
      console.error(`  âŒ FAILED [TEST 9]: Concurrency gagal. Sukses: ${successes.length}, Gagal: ${failures.length}`);
    }
  } catch (err) {
    console.error("  âŒ FAILED [TEST 9]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 10: Database Hanya Menyimpan HMAC (Plaintext Cannot Be Searched)
  // -------------------------------------------------------------
  try {
    console.log("\nâ–¶ [TEST 10] Security: Database tidak menyimpan plaintext token (Plaintext cannot be searched)...");
    const secureTokenRecord = await authRepo.createVerificationToken(testUserId, "EMAIL_VERIFICATION", { expiresInSeconds: 600 });

    // Cari menggunakan plaintext token
    const dbSearch = await basePrisma.verificationToken.findFirst({
      where: { token: secureTokenRecord.token }
    });

    if (dbSearch) {
      console.error("  âŒ FAILED [TEST 10]: Plaintext token ditemukan di database! HMAC tidak bekerja dengan benar.");
    } else {
      console.log("  âœ… SUCCESS: Token plaintext tidak dapat dicari di database (Hanya HMAC yang tersimpan).");
      passedCount++;
    }
  } catch (err) {
    console.error("  âŒ FAILED [TEST 10]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 11: Backward Compatibility: Legacy Reset Token Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\nâ–¶ [TEST 11] Security: Legacy JWT untuk Reset Password ditolak paska cutover...");
    const legacyResetJwt = jwt.sign(
      { userId: testUserId, action: "reset_password" },
      process.env.RESET_TOKEN_SECRET || process.env.ACCESS_TOKEN_SECRET,
      { expiresIn: "15m" }
    );

    await authRepo.resetPassword(legacyResetJwt, "FourthPassword123!@#");
    console.error("  âŒ FAILED [TEST 11]: Legacy JWT untuk reset_password masih berhasil lolos!");
  } catch (err) {
    if (err.message.includes("tidak valid") || err.message.includes("kedaluwarsa") || err.statusCode === 401) {
      console.log(`  âœ… SUCCESS: Legacy JWT Reset Token berhasil ditolak: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  âŒ FAILED [TEST 11] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // CLEANUP TEST DATA
  // -------------------------------------------------------------
  console.log("\nðŸ§¹ Membersihkan data pengujian dari basis data...");
  try {
    for (const uid of createdUserIds) {
      await basePrisma.verificationToken.deleteMany({ where: { userId: uid } });
      await basePrisma.refreshToken.deleteMany({ where: { userId: uid } });
      await basePrisma.user.deleteMany({ where: { id: uid } });
    }
    console.log("  âœ… Basis data bersih dari data pengujian VerificationToken.");
  } catch (cleanupErr) {
    console.warn("  âš ï¸  Pembersihan parsial:", cleanupErr.message);
  }

  console.log("\n=======================================================");
  console.log(`ðŸ“Š HASIL PENGUJIAN TASK T-06: ${passedCount}/${totalTests} TESTS LOLOS`);
  console.log("=======================================================\n");

  if (passedCount === totalTests) {
    console.log("ðŸŽ‰ SEMUA PENGUJIAN TASK T-06 (VERIFICATION TOKEN ANTI-REPLAY) LULUS!");
  } else {
    throw new Error(`Ada ${totalTests - passedCount} pengujian yang gagal.`);
  }
}

runVerificationTokenTests()
  .catch((err) => {
    console.error("Critical Failure:", err.message);
    process.exit(1);
  })
  .finally(async () => {
    await basePrisma.$disconnect();
    process.exit(0);
  });
