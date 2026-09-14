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
  console.log("🧪 MENJALANKAN TEST TASK T-06: VERIFICATION TOKEN & ANTI-REPLAY");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 8;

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
  let emailTokenRecord = null;
  let otpTokenRecord = null;
  try {
    console.log("▶ [TEST 1] Happy Path: Pembuatan token verifikasi hex & OTP numerik...");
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

    console.log("  ✅ SUCCESS: Token berhasil dibuat di database!");
    console.log(`     - Email Token Hex (Panjang 64): ${emailTokenRecord.token.substring(0, 16)}...`);
    console.log(`     - OTP WhatsApp (6-digit)      : ${otpTokenRecord.token}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: HAPPY PATH - Verifikasi & Konsumsi Token (Anti-Replay)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] Happy Path: Verifikasi dan konsumsi token (status becomes isUsed: true)...");
    const result = await authRepo.verifyAndConsumeToken(emailTokenRecord.token, "EMAIL_VERIFICATION");

    if (!result?.token?.isUsed) {
      throw new Error("Token tidak bertransformasi menjadi isUsed: true setelah dikonsumsi.");
    }
    if (result.user.id !== testUserId) {
      throw new Error("User pemilik token tidak cocok.");
    }

    // Cek fisik di basis data
    const dbToken = await basePrisma.verificationToken.findUnique({ where: { token: emailTokenRecord.token } });
    if (!dbToken || !dbToken.isUsed) {
      throw new Error("Kolom is_used di PostgreSQL belum bernilai true.");
    }

    console.log("  ✅ SUCCESS: Token berhasil dikonsumsi dan status isUsed di database terisi true.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 2]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 3: NEGATIVE PATH 1 - Anti-Replay: Token Bekas Pakai Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 3] Negative Path: Percobaan menggunakan kembali token yang sudah dikonsumsi (Anti-Replay)...");
    await authRepo.verifyAndConsumeToken(emailTokenRecord.token, "EMAIL_VERIFICATION");
    console.error("  ❌ FAILED [TEST 3]: Token bekas pakai berhasil dikonsumsi kembali (Replay Attack rentan)!");
  } catch (err) {
    if (err.message.includes("pernah digunakan") || err.message.includes("anti-replay") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Serangan Replay dicegah dengan pesan: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 3] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 4: NEGATIVE PATH 2 - Penolakan Token Kedaluwarsa (Expired Token)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 4] Negative Path: Percobaan konsumsi token yang telah kedaluwarsa...");
    const expiredRecord = await authRepo.createVerificationToken(testUserId, "EMAIL_VERIFICATION", { expiresInSeconds: -60 });
    await authRepo.verifyAndConsumeToken(expiredRecord.token, "EMAIL_VERIFICATION");
    console.error("  ❌ FAILED [TEST 4]: Token kedaluwarsa berhasil dikonsumsi!");
  } catch (err) {
    if (err.message.includes("kedaluwarsa") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Token kedaluwarsa ditolak dengan pesan: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 4] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 5: NEGATIVE PATH 3 - Penolakan Token dengan Tipe Mismatch
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 5] Negative Path: Token PASSWORD_RESET dikonsumsi sebagai EMAIL_VERIFICATION...");
    const resetTokenRecord = await authRepo.createVerificationToken(testUserId, "PASSWORD_RESET", { expiresInSeconds: 600 });
    await authRepo.verifyAndConsumeToken(resetTokenRecord.token, "EMAIL_VERIFICATION"); // Harusnya PASSWORD_RESET
    console.error("  ❌ FAILED [TEST 5]: Token tipe tidak cocok berhasil lolos!");
  } catch (err) {
    if (err.message.includes("tidak valid") || err.message.includes("tidak sesuai") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Mismatch tipe token ditolak: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 5] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 6: HAPPY PATH - End-to-End Forgot Password & Reset Password
  // -------------------------------------------------------------
  let generatedResetToken = null;
  try {
    console.log("\n▶ [TEST 6] Happy Path: End-to-End Forgot Password & Reset Password dengan VerificationToken...");
    await authRepo.forgotPassword(EMAIL_TEST);

    // Ambil token dari tabel verification_tokens
    const dbResetToken = await basePrisma.verificationToken.findFirst({
      where: { userId: testUserId, type: "PASSWORD_RESET", isUsed: false },
      orderBy: { createdAt: "desc" },
    });

    if (!dbResetToken) {
      throw new Error("VerificationToken bertipe PASSWORD_RESET tidak terbentuk di database.");
    }
    generatedResetToken = dbResetToken.token;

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
    const recheckToken = await basePrisma.verificationToken.findUnique({ where: { token: generatedResetToken } });
    if (!recheckToken.isUsed) throw new Error("Token reset password belum ditandai isUsed: true.");

    console.log("  ✅ SUCCESS: End-to-End reset password sukses dan token di-burn (single use)!");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 6]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 7: NEGATIVE PATH 4 - Replay Attack pada Reset Password Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 7] Negative Path: Mencoba reset password kedua kali menggunakan token yang sama...");
    await authRepo.resetPassword(generatedResetToken, "ThirdPassword123!@#");
    console.error("  ❌ FAILED [TEST 7]: Replay attack pada reset password berhasil!");
  } catch (err) {
    if (err.message.includes("pernah digunakan") || err.message.includes("tidak valid") || err.statusCode === 401) {
      console.log(`  ✅ SUCCESS: Replay attack reset password dicegah: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 7] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 8: HAPPY PATH - Backward Compatibility dengan JWT Legacy
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 8] Backward Compatibility: Verifikasi Email via JWT Token Legacy...");
    const legacyJwt = jwt.sign(
      { userId: testUserId, action: "verify_email" },
      process.env.RESET_TOKEN_SECRET || process.env.ACCESS_TOKEN_SECRET,
      { expiresIn: "15m" }
    );

    const verifyResult = await authRepo.verifyEmail(legacyJwt);
    if (!verifyResult?.message?.includes("berhasil") && !verifyResult?.message?.includes("terverifikasi")) {
      throw new Error("Gagal memproses verifikasi email legacy JWT.");
    }

    const verifiedUser = await basePrisma.user.findUnique({ where: { id: testUserId } });
    if (!verifiedUser.isVerified) {
      throw new Error("Kolom isVerified belum berubah menjadi true.");
    }

    console.log("  ✅ SUCCESS: Backward compatibility dengan JWT legacy berjalan mulus!");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 8]:", err.message);
  }

  // -------------------------------------------------------------
  // CLEANUP TEST DATA
  // -------------------------------------------------------------
  console.log("\n🧹 Membersihkan data pengujian dari basis data...");
  try {
    for (const uid of createdUserIds) {
      await basePrisma.verificationToken.deleteMany({ where: { userId: uid } });
      await basePrisma.refreshToken.deleteMany({ where: { userId: uid } });
      await basePrisma.user.deleteMany({ where: { id: uid } });
    }
    console.log("  ✅ Basis data bersih dari data pengujian VerificationToken.");
  } catch (cleanupErr) {
    console.warn("  ⚠️  Pembersihan parsial:", cleanupErr.message);
  }

  console.log("\n=======================================================");
  console.log(`📊 HASIL PENGUJIAN TASK T-06: ${passedCount}/${totalTests} TESTS LOLOS`);
  console.log("=======================================================\n");

  if (passedCount === totalTests) {
    console.log("🎉 SEMUA PENGUJIAN TASK T-06 (VERIFICATION TOKEN ANTI-REPLAY) LULUS!");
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
