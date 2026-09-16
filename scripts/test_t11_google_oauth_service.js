// scripts/test_t11_google_oauth_service.js
import 'dotenv/config';
import { GoogleOAuthService } from '../src/infrastructure/auth/GoogleOAuthService.js';

async function runT11Tests() {
  console.log("\n=======================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-11: GOOGLE OAUTH SERVICE");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 10;

  const MOCK_CLIENT_ID = "mock-google-client-id-12345.apps.googleusercontent.com";
  const MOCK_CLIENT_SECRET = "mock-client-secret-xyz";
  const MOCK_CALLBACK_URL = "http://localhost:3000/api/auth/google/callback";

  // -------------------------------------------------------------
  // TEST 1: HAPPY PATH - Pembuatan URL Otorisasi dengan State
  // -------------------------------------------------------------
  try {
    console.log("▶ [TEST 1] Happy Path: Menghasilkan URL otorisasi Google OAuth 2.0...");
    const service = new GoogleOAuthService({
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      callbackUrl: MOCK_CALLBACK_URL,
    });

    const state = "anti-csrf-random-state-token-123";
    const authUrl = service.getAuthorizationUrl(state);

    if (!authUrl.startsWith("https://accounts.google.com/o/oauth2/v2/auth?")) {
      throw new Error(`Base URL tidak valid: ${authUrl}`);
    }

    const url = new URL(authUrl);
    if (url.searchParams.get("client_id") !== MOCK_CLIENT_ID) {
      throw new Error("Query param client_id tidak cocok");
    }
    if (url.searchParams.get("redirect_uri") !== MOCK_CALLBACK_URL) {
      throw new Error("Query param redirect_uri tidak cocok");
    }
    if (url.searchParams.get("response_type") !== "code") {
      throw new Error("Query param response_type harus 'code'");
    }
    if (url.searchParams.get("state") !== state) {
      throw new Error("Query param state tidak cocok");
    }
    if (url.searchParams.get("scope") !== "openid email profile") {
      throw new Error("Query param scope default tidak cocok");
    }
    if (url.searchParams.get("access_type") !== "offline") {
      throw new Error("Query param access_type harus 'offline'");
    }
    if (url.searchParams.get("prompt") !== "select_account") {
      throw new Error("Query param prompt harus 'select_account'");
    }

    console.log("  ✅ SUCCESS: URL otorisasi berhasil dibentuk dengan parameter lengkap.");
    console.log(`     URL: ${authUrl.substring(0, 80)}...`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: HAPPY PATH - Otorisasi URL dengan Kustomisasi Opsi
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] Happy Path: Otorisasi URL dengan custom scope & prompt...");
    const service = new GoogleOAuthService({
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      callbackUrl: MOCK_CALLBACK_URL,
    });

    const authUrl = service.getAuthorizationUrl("state-custom", {
      scope: "openid email",
      prompt: "consent",
      accessType: "online",
    });

    const url = new URL(authUrl);
    if (url.searchParams.get("scope") !== "openid email") {
      throw new Error("Custom scope tidak diterapkan");
    }
    if (url.searchParams.get("prompt") !== "consent") {
      throw new Error("Custom prompt tidak diterapkan");
    }
    if (url.searchParams.get("access_type") !== "online") {
      throw new Error("Custom access_type tidak diterapkan");
    }

    console.log("  ✅ SUCCESS: Opsi kustom (scope, prompt, accessType) berhasil diaplikasikan.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 2]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 3: HAPPY PATH - Penukaran Code dengan Tokens (Mock Fetch)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 3] Happy Path: Penukaran Authorization Code menjadi Access & Refresh Token...");
    let capturedUrl = "";
    let capturedMethod = "";
    let capturedHeaders = {};
    let capturedBody = "";

    const mockFetch = async (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method || "GET";
      capturedHeaders = init?.headers || {};
      capturedBody = init?.body || "";

      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          access_token: "mock-google-access-token-abc",
          id_token: "mock-google-id-token-xyz",
          refresh_token: "mock-google-refresh-token-123",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid email profile",
        }),
      };
    };

    const service = new GoogleOAuthService({
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      callbackUrl: MOCK_CALLBACK_URL,
      fetchFn: mockFetch,
    });

    const tokenResponse = await service.exchangeCodeForTokens("valid-auth-code-123");

    if (capturedUrl !== "https://oauth2.googleapis.com/token") {
      throw new Error(`Endpoint token salah: ${capturedUrl}`);
    }
    if (capturedMethod !== "POST") {
      throw new Error(`HTTP method harus POST: ${capturedMethod}`);
    }
    if (capturedHeaders["Content-Type"] !== "application/x-www-form-urlencoded") {
      throw new Error("Content-Type header harus application/x-www-form-urlencoded");
    }

    const bodyParams = new URLSearchParams(capturedBody);
    if (bodyParams.get("code") !== "valid-auth-code-123") {
      throw new Error("Body param code tidak cocok");
    }
    if (bodyParams.get("client_id") !== MOCK_CLIENT_ID) {
      throw new Error("Body param client_id tidak cocok");
    }
    if (bodyParams.get("client_secret") !== MOCK_CLIENT_SECRET) {
      throw new Error("Body param client_secret tidak cocok");
    }
    if (bodyParams.get("redirect_uri") !== MOCK_CALLBACK_URL) {
      throw new Error("Body param redirect_uri tidak cocok");
    }
    if (bodyParams.get("grant_type") !== "authorization_code") {
      throw new Error("Body param grant_type harus authorization_code");
    }

    if (tokenResponse.access_token !== "mock-google-access-token-abc") {
      throw new Error("Access token tidak terambil dengan benar");
    }
    if (tokenResponse.refresh_token !== "mock-google-refresh-token-123") {
      throw new Error("Refresh token tidak terambil dengan benar");
    }

    console.log("  ✅ SUCCESS: Pertukaran token sukses menghasilkan payload token Google.");
    console.log(`     - access_token : ${tokenResponse.access_token}`);
    console.log(`     - token_type   : ${tokenResponse.token_type}`);
    console.log(`     - expires_in   : ${tokenResponse.expires_in}s`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 3]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 4: HAPPY PATH - Mengambil Profil Pengguna (Mock Fetch)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 4] Happy Path: Pengambilan data profil dari endpoint userinfo...");
    let capturedUrl = "";
    let capturedAuthHeader = "";

    const mockFetch = async (input, init) => {
      capturedUrl = String(input);
      capturedAuthHeader = init?.headers?.Authorization || "";

      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          sub: "109876543210987654321",
          email: "indra.wesign@gmail.com",
          email_verified: true,
          name: "Indra WeSign",
          picture: "https://lh3.googleusercontent.com/a/photo123",
          given_name: "Indra",
        }),
      };
    };

    const service = new GoogleOAuthService({
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      callbackUrl: MOCK_CALLBACK_URL,
      fetchFn: mockFetch,
    });

    const userInfo = await service.getUserInfo("mock-access-token-xyz");

    if (capturedUrl !== "https://www.googleapis.com/oauth2/v3/userinfo") {
      throw new Error(`Endpoint userinfo salah: ${capturedUrl}`);
    }
    if (capturedAuthHeader !== "Bearer mock-access-token-xyz") {
      throw new Error(`Authorization header tidak valid: ${capturedAuthHeader}`);
    }

    if (userInfo.googleId !== "109876543210987654321") {
      throw new Error("googleId (sub) tidak cocok");
    }
    if (userInfo.email !== "indra.wesign@gmail.com") {
      throw new Error("email tidak cocok");
    }
    if (userInfo.name !== "Indra WeSign") {
      throw new Error("name tidak cocok");
    }
    if (userInfo.picture !== "https://lh3.googleusercontent.com/a/photo123") {
      throw new Error("picture URL tidak cocok");
    }
    if (userInfo.isVerified !== true) {
      throw new Error("isVerified harus true");
    }

    console.log("  ✅ SUCCESS: Profil pengguna berhasil diambil dan dinormalisasi.");
    console.log(`     - googleId   : ${userInfo.googleId}`);
    console.log(`     - email      : ${userInfo.email}`);
    console.log(`     - name       : ${userInfo.name}`);
    console.log(`     - isVerified : ${userInfo.isVerified}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 4]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 5: NEGATIVE PATH - getAuthorizationUrl tanpa State
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 5] Negative Path: Penolakan URL Otorisasi tanpa state anti-CSRF...");
    const service = new GoogleOAuthService({
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      callbackUrl: MOCK_CALLBACK_URL,
    });

    let threw = false;
    try {
      service.getAuthorizationUrl("");
    } catch (err) {
      threw = true;
      if (!err.message.includes("state")) {
        throw new Error(`Pesan error tidak sesuai: ${err.message}`);
      }
    }

    if (!threw) throw new Error("Method seharusnya throw saat state kosong.");

    console.log("  ✅ SUCCESS: Berhasil menolak pembuatan URL jika parameter state tidak ada.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 5]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 6: NEGATIVE PATH - Konfigurasi Kurang / Tidak Ada
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 6] Negative Path: Penolakan jika Client ID / Callback URL belum diset...");
    const emptyService = new GoogleOAuthService({
      clientId: "",
      clientSecret: "",
      callbackUrl: "",
    });

    let threw = false;
    try {
      emptyService.getAuthorizationUrl("random-state");
    } catch (err) {
      threw = true;
      if (!err.message.includes("GOOGLE_CLIENT_ID")) {
        throw new Error(`Pesan error tidak sesuai: ${err.message}`);
      }
    }
    if (!threw) throw new Error("Method seharusnya throw saat clientId kosong.");

    console.log("  ✅ SUCCESS: Berhasil menolak eksekusi saat kredensial OAuth belum dikonfigurasi.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 6]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 7: NEGATIVE PATH - exchangeCodeForTokens tanpa Code
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 7] Negative Path: Penolakan penukaran token saat code kosong...");
    const service = new GoogleOAuthService({
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      callbackUrl: MOCK_CALLBACK_URL,
    });

    let threw = false;
    try {
      await service.exchangeCodeForTokens("");
    } catch (err) {
      threw = true;
      if (!err.message.includes("Authorization code")) {
        throw new Error(`Pesan error tidak sesuai: ${err.message}`);
      }
    }
    if (!threw) throw new Error("Method seharusnya throw saat code kosong.");

    console.log("  ✅ SUCCESS: Berhasil menolak penukaran token dengan authorization code kosong.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 7]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 8: NEGATIVE PATH - Respons Error 400 dari Google Token Endpoint
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 8] Negative Path: Penanganan respons gagal (400) dari Google Token API...");
    const mockFailFetch = async () => ({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => ({
        error: "invalid_grant",
        error_description: "Bad Request: Malformed auth code",
      }),
    });

    const service = new GoogleOAuthService({
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      callbackUrl: MOCK_CALLBACK_URL,
      fetchFn: mockFailFetch,
    });

    let threw = false;
    try {
      await service.exchangeCodeForTokens("expired-code-123");
    } catch (err) {
      threw = true;
      if (!err.message.includes("invalid_grant") && !err.message.includes("Malformed auth code")) {
        throw new Error(`Pesan error tidak mengandung deskripsi dari Google: ${err.message}`);
      }
      if (err.status !== 400) {
        throw new Error(`HTTP status code pada error tidak tersimpan: ${err.status}`);
      }
    }
    if (!threw) throw new Error("Method seharusnya throw saat Google mengembalikan 400.");

    console.log("  ✅ SUCCESS: Error dari Google API ditangkap dan dilempar secara deskriptif.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 8]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 9: NEGATIVE PATH - Respons UserInfo Tidak Lengkap (Missing Sub)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 9] Negative Path: Penolakan payload userinfo Google yang tidak lengkap...");
    const mockIncompleteFetch = async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({
        email: "incomplete@example.com",
        // 'sub' sengaja ditiadakan
      }),
    });

    const service = new GoogleOAuthService({
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      callbackUrl: MOCK_CALLBACK_URL,
      fetchFn: mockIncompleteFetch,
    });

    let threw = false;
    try {
      await service.getUserInfo("mock-token-abc");
    } catch (err) {
      threw = true;
      if (!err.message.includes("tidak lengkap")) {
        throw new Error(`Pesan error tidak sesuai: ${err.message}`);
      }
    }
    if (!threw) throw new Error("Method seharusnya throw saat profil tidak memuat sub.");

    console.log("  ✅ SUCCESS: Validasi profil menolak payload yang tidak memiliki identifier 'sub'.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 9]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 10: SECURITY - exchangeCodeForTokens tidak melakukan retry (Task T-3.2)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 10] Security: exchangeCodeForTokens tidak melakukan retry saat gagal...");
    let callCount = 0;
    const mockFailingFetch = async () => {
      callCount++;
      return {
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
        json: async () => ({ error: "server_error" }),
      };
    };

    const service = new GoogleOAuthService({
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      callbackUrl: MOCK_CALLBACK_URL,
      fetchFn: mockFailingFetch,
    });

    let threw = false;
    try {
      await service.exchangeCodeForTokens("mock-auth-code-123");
    } catch {
      threw = true;
    }

    if (!threw) throw new Error("Seharusnya melempar error saat HTTP 500");
    if (callCount !== 1) {
      throw new Error(`exchangeCodeForTokens memanggil fetch sebanyak ${callCount} kali. Seharusnya tepat 1 kali tanpa retry!`);
    }

    console.log("  ✅ SUCCESS: exchangeCodeForTokens dieksekusi tepat 1 kali tanpa retry.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 10]:", err.message);
  }

  console.log("\n=======================================================");
  console.log(`📊 HASIL TEST TASK T-11: ${passedCount}/${totalTests} TESTS BERHASIL`);
  console.log("=======================================================\n");

  if (passedCount !== totalTests) {
    process.exit(1);
  }
}

runT11Tests().catch((err) => {
  console.error("CRITICAL ERROR DALAM TEST T-11:", err);
  process.exit(1);
});
