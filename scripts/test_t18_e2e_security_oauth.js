// scripts/test_t18_e2e_security_oauth.js
import 'dotenv/config';
import crypto from 'crypto';
import request from 'supertest';
import { getPrisma } from '../src/config/prismaClient.js';
import { applySoftDeleteExtension } from '../src/infrastructure/prisma/softDeleteMiddleware.js';
import { createApp } from '../src/app.js';
import { signPdfWithPrivateKey } from '../src/infrastructure/pdf/PdfCryptographicSigner.js';

const basePrisma = getPrisma();
const prisma = applySoftDeleteExtension(basePrisma);
const { app, container } = createApp({ prisma });

const suffix = Date.now();
const createdUserIds = [];

async function runT18SecurityTests() {
  console.log("\n=======================================================");
  console.log("🔒 MENJALANKAN TEST TASK T-18: E2E SECURITY & FUNCTIONAL OAUTH");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 9;

  // -------------------------------------------------------------
  // TEST 1: CSRF Security - Penolakan State Mismatch
  // -------------------------------------------------------------
  try {
    console.log("▶ [TEST 1] CSRF Defense: Simulasi serangan pemalsuan state dari domain asing...");
    const res = await request(app)
      .get('/api/auth/google/callback?code=mock_code_attacker&state=attacker_fake_state')
      .set('x-forwarded-for', `10.99.1.${suffix % 200 + 1}`)
      .set('Cookie', ['oauth_state=victim_legit_state']);

    if (res.status !== 302 || !res.headers.location.includes('error=csrf_detected')) {
      throw new Error(`State mismatch gagal dideteksi: ${res.headers.location}`);
    }

    console.log("  ✅ SUCCESS: Serangan CSRF state mismatch berhasil ditangkis.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: CSRF Security - Penolakan Tanpa Cookie oauth_state
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] CSRF Defense: Permintaan callback tanpa cookie oauth_state...");
    const res = await request(app)
      .get('/api/auth/google/callback?code=mock_code&state=some_state')
      .set('x-forwarded-for', `10.99.2.${suffix % 200 + 1}`);

    if (res.status !== 302 || !res.headers.location.includes('error=csrf_detected')) {
      throw new Error(`Permintaan tanpa cookie lolos: ${res.headers.location}`);
    }

    console.log("  ✅ SUCCESS: Callback tanpa cookie state terdeteksi dan diblokir.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 2]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 3: User Consent Denial - Google Menolak / Dibatalkan
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 3] OAuth Consent: Penanganan pembatalan izin di consent screen...");
    const res = await request(app)
      .get('/api/auth/google/callback?error=access_denied')
      .set('x-forwarded-for', `10.99.3.${suffix % 200 + 1}`)
      .set('Cookie', ['oauth_state=active_state']);

    if (res.status !== 302 || !res.headers.location.includes('error=access_denied')) {
      throw new Error(`Penolakan izin Google tidak diteruskan dengan benar: ${res.headers.location}`);
    }

    console.log("  ✅ SUCCESS: Penolakan consent dialihkan ke halaman login dengan pesan yang aman.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 3]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 4: Auto-Provisioning Pengguna Baru via Google SSO
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 4] Account Lifecycle: Auto-provisioning akun baru (UU PDP & Google Identity)...");
    const authRepo = container.repositories.authRepository;

    const newGoogleUser = {
      googleId: `google-e2e-sub-${suffix}-1`,
      email: `new.e2e.${suffix}@example.com`,
      name: "E2E Google User",
      picture: "https://lh3.googleusercontent.com/a/e2e-avatar",
    };

    const result = await authRepo.handleGoogleAuth(newGoogleUser, {
      ip: "127.0.0.1",
      userAgent: "SecuritySuite/1.0",
    });

    if (!result?.session?.access_token || !result?.session?.refresh_token) {
      throw new Error("Token otentikasi gagal diterbitkan.");
    }

    const dbUser = await basePrisma.user.findUnique({ where: { email: newGoogleUser.email } });
    if (!dbUser) throw new Error("Pengguna tidak tercatat di database.");
    createdUserIds.push(dbUser.id);

    if (dbUser.password !== null) throw new Error("Akun Google tidak boleh memiliki hash password lokal.");
    if (dbUser.isVerified !== true) throw new Error("isVerified akun Google harus bernilai true.");
    if (dbUser.userStatus !== "ACTIVE") throw new Error("userStatus akun Google harus bernilai ACTIVE.");
    if (dbUser.authProvider !== "google") throw new Error("authProvider harus 'google'.");

    console.log("  ✅ SUCCESS: Auto-provisioning akun baru memenuhi seluruh standar identitas Google & UU PDP.");
    console.log(`     - User ID        : ${dbUser.id}`);
    console.log(`     - Password Null  : ${dbUser.password === null}`);
    console.log(`     - Email Verified : ${dbUser.isVerified}`);
    console.log(`     - User Status    : ${dbUser.userStatus}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 4]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 5: Account Linking - Pengguna Lokal Menautkan Google SSO
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 5] Account Linking: Pengguna lokal menautkan identitas Google dengan email yang sama...");
    const authRepo = container.repositories.authRepository;

    const localEmail = `local.link.${suffix}@example.com`;
    const localUser = await basePrisma.user.create({
      data: {
        id: crypto.randomUUID(),
        email: localEmail,
        name: "Local User Pre-Link",
        password: "$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUUabcdefghijk",
        authProvider: "local",
        isVerified: false,
        userStatus: "ACTIVE",
      },
    });
    createdUserIds.push(localUser.id);

    const linkingGoogleProfile = {
      googleId: `google-link-sub-${suffix}-2`,
      email: localEmail,
      name: "Local User Linked",
      picture: "https://lh3.googleusercontent.com/a/linked-avatar",
    };

    await authRepo.handleGoogleAuth(linkingGoogleProfile, { ip: "127.0.0.1" });

    const updatedUser = await basePrisma.user.findUnique({ where: { id: localUser.id } });
    if (updatedUser.googleId !== linkingGoogleProfile.googleId) {
      throw new Error("googleId tidak tertaut ke akun lokal.");
    }
    if (updatedUser.isVerified !== true) {
      throw new Error("isVerified tidak ter-upgrade menjadi true setelah login Google.");
    }

    console.log("  ✅ SUCCESS: Akun lokal berhasil ditautkan ke akun Google secara aman.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 5]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 6: Soft Delete Security - Akun Terhapus Ditolak Login
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 6] Soft Delete: Pengguna yang dihapus (deletedAt != null) ditolak autentikasi...");
    const authRepo = container.repositories.authRepository;

    const deletedEmail = `deleted.${suffix}@example.com`;
    const deletedUser = await basePrisma.user.create({
      data: {
        id: crypto.randomUUID(),
        email: deletedEmail,
        name: "Deleted User",
        googleId: `google-deleted-sub-${suffix}-3`,
        authProvider: "google",
        deletedAt: new Date(), // Telah di-soft delete
      },
    });
    createdUserIds.push(deletedUser.id);

    let threw = false;
    try {
      await authRepo.handleGoogleAuth({
        googleId: `google-deleted-sub-${suffix}-3`,
        email: deletedEmail,
      });
    } catch (err) {
      threw = true;
      if (!err.message.includes("dinonaktifkan") && !err.message.includes("dihapus")) {
        throw new Error(`Pesan error soft-delete tidak sesuai: ${err.message}`);
      }
    }

    if (!threw) throw new Error("Seharusnya akun terhapus ditolak login.");

    console.log("  ✅ SUCCESS: Pengguna berstatus soft-delete terblokir mutlak dari sistem.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 6]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 7: Account Status Security - Akun SUSPENDED Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 7] Account Suspension: Pengguna berstatus SUSPENDED ditolak autentikasi...");
    const authRepo = container.repositories.authRepository;

    const suspendedEmail = `suspend.e2e.${suffix}@example.com`;
    const suspendedUser = await basePrisma.user.create({
      data: {
        id: crypto.randomUUID(),
        email: suspendedEmail,
        name: "Suspended User E2E",
        googleId: `google-susp-sub-${suffix}-4`,
        authProvider: "google",
        userStatus: "SUSPENDED",
      },
    });
    createdUserIds.push(suspendedUser.id);

    let threw = false;
    try {
      await authRepo.handleGoogleAuth({
        googleId: `google-susp-sub-${suffix}-4`,
        email: suspendedEmail,
      });
    } catch (err) {
      threw = true;
      if (!err.message.includes("di-suspend")) {
        throw new Error(`Pesan error suspension tidak sesuai: ${err.message}`);
      }
    }

    if (!threw) throw new Error("Seharusnya akun suspended ditolak login.");

    console.log("  ✅ SUCCESS: Pengguna berstatus SUSPENDED ditolak login ke sistem.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 7]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 8: RAM Hardening (CWE-226) - Zero-Memory Wipe Sertifikat .p12
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 8] RAM Sanitization: Buffer kata sandi sertifikat di-zero-wipe seketika...");
    const sensitivePass = Buffer.from("UltraClassifiedPassphrase987!", "utf-8");

    try {
      await signPdfWithPrivateKey(Buffer.from("dummy-pdf"), Buffer.from("dummy-p12"), sensitivePass);
    } catch {
      // expected error
    }

    const isCompletelyZeroed = sensitivePass.every((byte) => byte === 0);
    if (!isCompletelyZeroed) {
      throw new Error("Password Buffer tidak ter-wipe (masih ada residu byte di memori)!");
    }

    console.log("  ✅ SUCCESS: CWE-226 memory sanitization terbukti membersihkan RAM buffer.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 8]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 9: Anti-Collision Identity Defense (Task T-3.3)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 9] Anti-Collision Defense: Deteksi konflik identitas akun Google & email ganda...");
    const authRepo = container.repositories.authRepository;

    const emailA = `collision.usera.${suffix}@example.com`;
    const emailB = `collision.userb.${suffix}@example.com`;

    const userA_Id = crypto.randomUUID();
    const userA = await basePrisma.user.create({
      data: {
        id: userA_Id,
        email: emailA,
        name: "User A with Google",
        googleId: `google-sub-a-${suffix}`,
        authProvider: "google",
        isVerified: true,
        userStatus: "ACTIVE",
      },
    });
    createdUserIds.push(userA.id);

    const userB_Id = crypto.randomUUID();
    const userB = await basePrisma.user.create({
      data: {
        id: userB_Id,
        email: emailB,
        name: "User B Local",
        googleId: null,
        authProvider: "local",
        isVerified: true,
        userStatus: "ACTIVE",
      },
    });
    createdUserIds.push(userB.id);

    // Kasus 1: googleId menunjuk ke User A, tapi email menunjuk ke User B
    let threwCollision = false;
    try {
      await authRepo.handleGoogleAuth({
        googleId: `google-sub-a-${suffix}`,
        email: emailB,
        name: "Conflicted User",
      });
    } catch (err) {
      threwCollision = true;
      if (!err.message.includes("Konflik identitas")) {
        throw new Error(`Pesan error konflik identitas tidak sesuai: ${err.message}`, { cause: err });
      }
    }
    if (!threwCollision) throw new Error("Collision akun Google (User A vs User B) gagal dideteksi!");

    // Kasus 2: Email user sudah terikat googleId lain
    let threwBound = false;
    try {
      await authRepo.handleGoogleAuth({
        googleId: `different-google-sub-${suffix}`,
        email: emailA,
        name: "Hijack Attempt",
      });
    } catch (err) {
      threwBound = true;
      if (!err.message.includes("Email sudah terikat")) {
        throw new Error(`Pesan error email terikat Google lain tidak sesuai: ${err.message}`, { cause: err });
      }
    }
    if (!threwBound) throw new Error("Percobaan mengikat email yang sudah punya googleId berbeda gagal ditolak!");

    console.log("  ✅ SUCCESS: Anti-collision berhasil menolak konflik identitas ganda dan pembajakan tautan Google ID.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 9]:", err.message);
  }

  // Cleanup Database
  try {
    if (createdUserIds.length > 0) {
      await basePrisma.refreshToken.deleteMany({ where: { userId: { in: createdUserIds } } });
      await basePrisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      console.log(`\n🧹 Cleanup selesai: ${createdUserIds.length} user uji coba dibersihkan.`);
    }
  } catch (cleanupErr) {
    console.warn("Peringatan saat cleanup:", cleanupErr.message);
  }

  console.log("\n=======================================================");
  console.log(`📊 HASIL TEST TASK T-18: ${passedCount}/${totalTests} TESTS BERHASIL`);
  console.log("=======================================================\n");

  if (passedCount !== totalTests) {
    process.exit(1);
  }

  process.exit(0);
}

runT18SecurityTests().catch((err) => {
  console.error("CRITICAL ERROR DALAM TEST T-18:", err);
  process.exit(1);
});
