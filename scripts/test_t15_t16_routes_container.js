// scripts/test_t15_t16_routes_container.js
import 'dotenv/config';
import request from 'supertest';
import { getPrisma } from '../src/config/prismaClient.js';
import { applySoftDeleteExtension } from '../src/infrastructure/prisma/softDeleteMiddleware.js';
import { createContainer } from '../src/container.js';
import { createApp } from '../src/app.js';
import { GoogleOAuthService } from '../src/infrastructure/auth/GoogleOAuthService.js';

async function runT15T16Tests() {
  console.log("\n=======================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-15 & T-16: ROUTES & CONTAINER");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 5;

  const prisma = applySoftDeleteExtension(getPrisma());

  // -------------------------------------------------------------
  // TEST 1: Container Dependency Injection (T-16)
  // -------------------------------------------------------------
  try {
    console.log("▶ [TEST 1] Container: Verifikasi registrasi GoogleOAuthService di DI container...");
    const container = createContainer(prisma);

    if (!container.services.googleOAuthService) {
      throw new Error("googleOAuthService tidak terdaftar di container.services.");
    }
    if (!(container.services.googleOAuthService instanceof GoogleOAuthService)) {
      throw new Error("googleOAuthService bukan instansiasi dari GoogleOAuthService.");
    }

    if (!container.useCases.authUseCases.googleOAuthService) {
      throw new Error("googleOAuthService tidak diinject ke authUseCases.");
    }

    if (typeof container.controllers.authController.googleAuth !== 'function') {
      throw new Error("Handler authController.googleAuth tidak ditemukan.");
    }
    if (typeof container.controllers.authController.googleCallback !== 'function') {
      throw new Error("Handler authController.googleCallback tidak ditemukan.");
    }

    console.log("  ✅ SUCCESS: Container berhasil merangkai GoogleOAuthService -> AuthUseCases -> AuthController.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: HTTP GET /api/auth/google Endpoint (T-15)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] HTTP GET /api/auth/google: Inisiasi SSO & Set Cookie Anti-CSRF...");
    const { app } = createApp({ prisma });

    const res = await request(app)
      .get('/api/auth/google')
      .set('x-forwarded-for', `10.88.2.${Date.now() % 200 + 1}`);

    if (res.status !== 302) {
      throw new Error(`Expected HTTP 302 redirect, got HTTP ${res.status}`);
    }

    const location = res.headers.location;
    if (!location || !location.startsWith("https://accounts.google.com/o/oauth2/v2/auth?")) {
      throw new Error(`Location header redirect salah: ${location}`);
    }

    const cookies = res.headers['set-cookie'] || [];
    const stateCookie = cookies.find((c) => c.includes('oauth_state='));
    if (!stateCookie) {
      throw new Error("Cookie oauth_state tidak diset di respons header.");
    }
    if (!stateCookie.includes('HttpOnly')) {
      throw new Error("Cookie oauth_state wajib memiliki flag HttpOnly.");
    }

    console.log("  ✅ SUCCESS: Endpoint /api/auth/google aktif, redirect ke Google dan set HttpOnly cookie.");
    console.log(`     - Location : ${location.substring(0, 60)}...`);
    console.log(`     - Cookie   : ${stateCookie.split(';')[0]}; HttpOnly`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 2]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 3: HTTP GET /api/auth/google/callback CSRF State Mismatch (T-15)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 3] HTTP GET /api/auth/google/callback: Deteksi Serangan CSRF (State Mismatch)...");
    const { app } = createApp({ prisma });

    const res = await request(app)
      .get('/api/auth/google/callback?code=mock-code&state=forged-state-999')
      .set('x-forwarded-for', `10.88.3.${Date.now() % 200 + 1}`)
      .set('Cookie', ['oauth_state=legit-state-111']);

    if (res.status !== 302) {
      throw new Error(`Expected HTTP 302 redirect, got HTTP ${res.status}`);
    }

    const location = res.headers.location;
    if (!location || !location.includes('error=csrf_detected')) {
      throw new Error(`Location seharusnya mengarah ke error=csrf_detected, got: ${location}`);
    }

    const cookies = res.headers['set-cookie'] || [];
    const clearCookie = cookies.find((c) => c.includes('oauth_state=;'));
    if (!clearCookie) {
      throw new Error("Cookie oauth_state harus dibersihkan (cleared) setelah percobaan callback.");
    }

    console.log("  ✅ SUCCESS: Anti-CSRF protection menolak state mismatch dan membersihkan cookie.");
    console.log(`     - Redirected to : ${location}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 3]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 4: HTTP GET /api/auth/google/callback User Cancelled (access_denied)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 4] HTTP GET /api/auth/google/callback: Penolakan Izin User di Google...");
    const { app } = createApp({ prisma });

    const res = await request(app)
      .get('/api/auth/google/callback?error=access_denied')
      .set('x-forwarded-for', `10.88.4.${Date.now() % 200 + 1}`)
      .set('Cookie', ['oauth_state=state-123']);

    if (res.status !== 302) {
      throw new Error(`Expected HTTP 302 redirect, got HTTP ${res.status}`);
    }

    const location = res.headers.location;
    if (!location || !location.includes('error=access_denied')) {
      throw new Error(`Location seharusnya memuat error=access_denied, got: ${location}`);
    }

    console.log("  ✅ SUCCESS: Penolakan otorisasi ditangani dengan redirect error.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 4]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 5: HTTP GET /api/auth/google/callback Missing Code
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 5] HTTP GET /api/auth/google/callback: Missing Code Parameter...");
    const { app } = createApp({ prisma });

    const state = "matched-state-888";
    const res = await request(app)
      .get(`/api/auth/google/callback?state=${state}`)
      .set('x-forwarded-for', `10.88.5.${Date.now() % 200 + 1}`)
      .set('Cookie', [`oauth_state=${state}`]);

    if (res.status !== 302) {
      throw new Error(`Expected HTTP 302 redirect, got HTTP ${res.status}`);
    }

    const location = res.headers.location;
    if (!location || !location.includes('error=missing_code')) {
      throw new Error(`Location seharusnya memuat error=missing_code, got: ${location}`);
    }

    console.log("  ✅ SUCCESS: Permintaan tanpa code diarahkan ke error=missing_code.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 5]:", err.message);
  }

  console.log("\n=======================================================");
  console.log(`📊 HASIL TEST TASK T-15 & T-16: ${passedCount}/${totalTests} TESTS BERHASIL`);
  console.log("=======================================================\n");

  if (passedCount !== totalTests) {
    process.exit(1);
  }

  process.exit(0);
}

runT15T16Tests().catch((err) => {
  console.error("CRITICAL ERROR DALAM TEST T-15 & T-16:", err);
  process.exit(1);
});
