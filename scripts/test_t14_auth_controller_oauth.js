// scripts/test_t14_auth_controller_oauth.js
import 'dotenv/config';
import { createAuthController } from '../src/controllers/authController.js';

async function runT14Tests() {
  console.log("\n=======================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-14: CONTROLLER AUTH & ANTI-CSRF");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 7;

  const createMockRes = () => {
    const res = {
      cookies: {},
      clearedCookies: {},
      headers: {},
      redirectUrl: null,
      statusCode: 200,
      set(name, val) {
        this.headers[name] = val;
        return this;
      },
      cookie(name, val, opts) {
        this.cookies[name] = { val, opts };
        return this;
      },
      clearCookie(name, opts) {
        this.clearedCookies[name] = opts;
        return this;
      },
      redirect(url) {
        this.redirectUrl = url;
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.jsonData = data;
        return this;
      },
    };
    return res;
  };

  const createMockAuthService = (overrides = {}) => ({
    getGoogleAuthUrl: (state) => `https://accounts.google.com/o/oauth2/v2/auth?state=${state}&client_id=test-id`,
    handleGoogleCallback: async () => {
      if (overrides.shouldFailCallback) {
        const err = new Error("Akun Google ditolak oleh sistem.");
        err.code = "ACCOUNT_REJECTED";
        throw err;
      }
      return {
        session: {
          access_token: "mock-jwt-access-token",
          refresh_token: "mock-jwt-refresh-token",
          expires_in: 900,
        },
        user: { id: "user-123", email: "test@example.com" },
      };
    },
    ...overrides,
  });

  // -------------------------------------------------------------
  // TEST 1: HAPPY PATH - googleAuth Memasang Cookie & Redirect ke Google
  // -------------------------------------------------------------
  try {
    console.log("▶ [TEST 1] Happy Path: googleAuth memasang cookie HttpOnly anti-CSRF dan redirect...");
    const mockAuthService = createMockAuthService();
    const controller = createAuthController(mockAuthService);

    const req = { headers: {} };
    const res = createMockRes();

    await controller.googleAuth(req, res);

    if (!res.cookies.oauth_state) {
      throw new Error("Cookie oauth_state tidak terpasang.");
    }
    if (res.cookies.oauth_state.opts.httpOnly !== true) {
      throw new Error("Cookie oauth_state harus diset dengan httpOnly: true.");
    }
    if (!res.redirectUrl || !res.redirectUrl.includes("accounts.google.com")) {
      throw new Error("Redirect URL tidak mengarah ke Google OAuth.");
    }

    console.log("  ✅ SUCCESS: Endpoint /google berhasil mengeset cookie anti-CSRF dan redirect ke Google.");
    console.log(`     - Generated State : ${res.cookies.oauth_state.val.substring(0, 16)}...`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: HAPPY PATH - googleCallback Memasang Cookie Sesi & Redirect Aman (Task T-3.5)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] Happy Path: googleCallback memasang cookie sesi HttpOnly & redirect tanpa token di URL...");
    const mockAuthService = createMockAuthService();
    const controller = createAuthController(mockAuthService);

    const validState = "valid-matching-state-token-123456789";
    const req = {
      query: { code: "valid-google-code-abc", state: validState },
      cookies: { oauth_state: validState },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = createMockRes();

    await controller.googleCallback(req, res);

    if (!res.clearedCookies.oauth_state) {
      throw new Error("Cookie oauth_state tidak dibersihkan setelah callback.");
    }

    if (!res.redirectUrl || !res.redirectUrl.includes("/dashboard")) {
      throw new Error(`Redirect URL tidak mengarah ke frontend /dashboard: ${res.redirectUrl}`);
    }
    if (res.redirectUrl.includes("token=") || res.redirectUrl.includes("refresh_token=")) {
      throw new Error("Redirect URL membocorkan access/refresh token di parameter URL!");
    }
    if (!res.cookies.wesign_access || !res.cookies.wesign_refresh) {
      throw new Error("Cookie wesign_access atau wesign_refresh tidak terpasang.");
    }
    if (res.cookies.wesign_access.opts.httpOnly !== true || res.cookies.wesign_refresh.opts.httpOnly !== true) {
      throw new Error("Cookie sesi harus diset dengan httpOnly: true.");
    }
    if (res.headers["Cache-Control"] !== "no-store" || res.headers["Referrer-Policy"] !== "no-referrer") {
      throw new Error("Header keamanan Cache-Control: no-store dan Referrer-Policy: no-referrer tidak terpasang.");
    }

    console.log("  ✅ SUCCESS: googleCallback berhasil mengeset cookie sesi dan redirect ke dashboard tanpa token di URL.");
    console.log(`     - Redirect URL: ${res.redirectUrl}`);
    console.log(`     - Cache-Control: ${res.headers["Cache-Control"]}, Referrer-Policy: ${res.headers["Referrer-Policy"]}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 2]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 3: NEGATIVE PATH - State Mismatch (Serangan CSRF)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 3] Negative Path: Penolakan callback saat state tidak cocok (Anti-CSRF)...");
    const mockAuthService = createMockAuthService();
    const controller = createAuthController(mockAuthService);

    const req = {
      query: { code: "some-code", state: "attacker-forged-state" },
      cookies: { oauth_state: "legitimate-client-state" },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = createMockRes();

    await controller.googleCallback(req, res);

    if (!res.clearedCookies.oauth_state) {
      throw new Error("Cookie oauth_state harus tetap dibersihkan.");
    }

    if (!res.redirectUrl.includes("error=csrf_detected")) {
      throw new Error(`Redirect seharusnya mengarahkan ke error=csrf_detected: ${res.redirectUrl}`);
    }

    console.log("  ✅ SUCCESS: Upaya penipuan state ditolak dan diarahkan ke error=csrf_detected.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 3]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 4: NEGATIVE PATH - Missing State Cookie (Cookie Kadaluwarsa / Diblokir)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 4] Negative Path: Penolakan callback saat cookie oauth_state tidak ada...");
    const mockAuthService = createMockAuthService();
    const controller = createAuthController(mockAuthService);

    const req = {
      query: { code: "some-code", state: "valid-looking-state" },
      cookies: {}, // Kosong
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = createMockRes();

    await controller.googleCallback(req, res);

    if (!res.redirectUrl.includes("error=csrf_detected")) {
      throw new Error(`Redirect seharusnya mengarahkan ke error=csrf_detected: ${res.redirectUrl}`);
    }

    console.log("  ✅ SUCCESS: Callback tanpa cookie state ditolak sebagai indikasi CSRF.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 4]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 5: NEGATIVE PATH - Google Mengembalikan Error / User Batalkan Otorisasi
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 5] Negative Path: Penanganan user menolak akses (error dari Google)...");
    const mockAuthService = createMockAuthService();
    const controller = createAuthController(mockAuthService);

    const req = {
      query: { error: "access_denied" },
      cookies: { oauth_state: "state-123" },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = createMockRes();

    await controller.googleCallback(req, res);

    if (!res.redirectUrl.includes("error=access_denied")) {
      throw new Error(`Redirect seharusnya memuat error=access_denied: ${res.redirectUrl}`);
    }

    console.log("  ✅ SUCCESS: Penolakan izin oleh user di Google ditangani dengan redirect gracefully.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 5]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 6: NEGATIVE PATH - Authorization Code Hilang
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 6] Negative Path: Penanganan parameter code kosong dari callback...");
    const mockAuthService = createMockAuthService();
    const controller = createAuthController(mockAuthService);

    const state = "matched-state-123";
    const req = {
      query: { state, code: "" },
      cookies: { oauth_state: state },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = createMockRes();

    await controller.googleCallback(req, res);

    if (!res.redirectUrl.includes("error=missing_code")) {
      throw new Error(`Redirect seharusnya memuat error=missing_code: ${res.redirectUrl}`);
    }

    console.log("  ✅ SUCCESS: Callback tanpa code otorisasi diarahkan ke error=missing_code.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 6]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 7: NEGATIVE PATH - Kegagalan UseCase (Redirect dengan Error Code)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 7] Negative Path: Kegagalan proses autentikasi use case diarahkan ke FE...");
    const failingAuthService = createMockAuthService({ shouldFailCallback: true });
    const controller = createAuthController(failingAuthService);

    const state = "matched-state-999";
    const req = {
      query: { state, code: "rejected-code" },
      cookies: { oauth_state: state },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = createMockRes();

    await controller.googleCallback(req, res);

    if (!res.redirectUrl.includes("error=ACCOUNT_REJECTED")) {
      throw new Error(`Redirect seharusnya memuat error=ACCOUNT_REJECTED: ${res.redirectUrl}`);
    }

    console.log("  ✅ SUCCESS: Error aplikasi terenkapsulasi dan diarahkan ke frontend login error.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 7]:", err.message);
  }

  console.log("\n=======================================================");
  console.log(`📊 HASIL TEST TASK T-14: ${passedCount}/${totalTests} TESTS BERHASIL`);
  console.log("=======================================================\n");

  if (passedCount !== totalTests) {
    process.exit(1);
  }

  process.exit(0);
}

runT14Tests().catch((err) => {
  console.error("CRITICAL ERROR DALAM TEST T-14:", err);
  process.exit(1);
});
