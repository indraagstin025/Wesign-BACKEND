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
      redirectUrl: null,
      statusCode: 200,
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
    handleGoogleCallback: async (code) => {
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

    const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const res = createMockRes();

    await controller.googleAuth(req, res);

    if (!res.cookies.oauth_state) {
      throw new Error("Cookie oauth_state tidak diset di response.");
    }
    const { val: stateVal, opts: stateOpts } = res.cookies.oauth_state;
    if (!stateVal || stateVal.length < 32) {
      throw new Error(`Nilai state tidak memadai: ${stateVal}`);
    }
    if (!stateOpts.httpOnly || stateOpts.sameSite !== "lax") {
      throw new Error("Atribut cookie keamanan (httpOnly, sameSite) tidak sesuai.");
    }

    if (!res.redirectUrl || !res.redirectUrl.includes(`state=${stateVal}`)) {
      throw new Error(`Redirect URL tidak memuat state yang dihasilkan: ${res.redirectUrl}`);
    }

    console.log("  ✅ SUCCESS: googleAuth berhasil menerbitkan cookie state dan redirect.");
    console.log(`     - Generated State : ${stateVal.substring(0, 24)}...`);
    console.log(`     - Redirect URL    : ${res.redirectUrl.substring(0, 60)}...`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: HAPPY PATH - googleCallback Valid State & Token Redirect
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] Happy Path: googleCallback sukses validasi state dan redirect ke FE...");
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

    if (!res.redirectUrl || !res.redirectUrl.includes("/auth/callback")) {
      throw new Error(`Redirect URL tidak mengarah ke frontend /auth/callback: ${res.redirectUrl}`);
    }
    if (!res.redirectUrl.includes("token=mock-jwt-access-token")) {
      throw new Error("Redirect URL tidak memuat access token.");
    }
    if (!res.redirectUrl.includes("refresh_token=mock-jwt-refresh-token")) {
      throw new Error("Redirect URL tidak memuat refresh token.");
    }

    console.log("  ✅ SUCCESS: googleCallback berhasil menukarkan token dan redirect ke FE callback.");
    console.log(`     - FE Callback URL : ${res.redirectUrl}`);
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
