// scripts/test_t13_usecases_google_auth.js
import 'dotenv/config';
import crypto from 'crypto';
import { getPrisma } from '../src/config/prismaClient.js';
import { applySoftDeleteExtension } from '../src/infrastructure/prisma/softDeleteMiddleware.js';
import PrismaAuthRepository from '../src/repository/prisma/PrismaAuthRepository.js';
import { GoogleOAuthService } from '../src/infrastructure/auth/GoogleOAuthService.js';
import HandleGoogleCallback from '../src/application/auth/commands/HandleGoogleCallback.js';
import { AuthUseCases } from '../src/application/auth/AuthUseCases.js';

const basePrisma = getPrisma();
const prisma = applySoftDeleteExtension(basePrisma);
const authRepo = new PrismaAuthRepository(prisma);

const suffix = Date.now();
const createdUserIds = [];

async function runT13Tests() {
  console.log("\n=======================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-13: APPLICATION USE CASES GOOGLE AUTH");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 8;

  // Mock Google OAuth Service
  const createMockOAuthService = (options = {}) => {
    const defaultProfile = {
      sub: `google-usecase-sub-${suffix}`,
      email: `usecase.${suffix}@example.com`,
      email_verified: true,
      name: "UseCase Test User",
      picture: "https://lh3.googleusercontent.com/a/uc-test-photo",
    };

    const mockFetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.includes("oauth2.googleapis.com/token")) {
        if (options.failExchange) {
          return {
            ok: false,
            status: 400,
            statusText: "Bad Request",
            json: async () => ({ error: "invalid_grant", error_description: "Code expired" }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: "mock-uc-access-token",
            id_token: "mock-uc-id-token",
            token_type: "Bearer",
            expires_in: 3600,
          }),
        };
      }

      if (urlStr.includes("userinfo")) {
        if (options.failUserInfo) {
          return {
            ok: false,
            status: 401,
            statusText: "Unauthorized",
            json: async () => ({ error: "invalid_token" }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => (options.profile || defaultProfile),
        };
      }

      return { ok: false, status: 404, json: async () => ({}) };
    };

    return new GoogleOAuthService({
      clientId: "mock-client-id",
      clientSecret: "mock-client-secret",
      callbackUrl: "http://localhost:3000/api/auth/google/callback",
      fetchFn: mockFetch,
    });
  };

  // -------------------------------------------------------------
  // TEST 1: HAPPY PATH - getGoogleAuthUrl melalui AuthUseCases
  // -------------------------------------------------------------
  try {
    console.log("▶ [TEST 1] Happy Path: AuthUseCases.getGoogleAuthUrl menghasilkan redirect URL...");
    const oauthService = createMockOAuthService();
    const authUseCases = new AuthUseCases(authRepo, oauthService);

    const state = "csrf-security-token-9988";
    const authUrl = authUseCases.getGoogleAuthUrl(state);

    if (!authUrl.includes("state=csrf-security-token-9988")) {
      throw new Error("State parameter tidak ada di authorization URL");
    }
    if (!authUrl.includes("client_id=mock-client-id")) {
      throw new Error("client_id tidak ada di authorization URL");
    }

    console.log("  ✅ SUCCESS: AuthUseCases sukses mendelegasikan pembuatan URL otorisasi.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: HAPPY PATH - HandleGoogleCallback.execute alur lengkap
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] Happy Path: HandleGoogleCallback eksekusi alur login/register...");
    const oauthService = createMockOAuthService();
    const handleGoogleCallback = new HandleGoogleCallback(authRepo, oauthService);

    const result = await handleGoogleCallback.execute("mock-auth-code-123", {
      ip: "127.0.0.1",
      userAgent: "UseCaseTester/1.0",
    });

    if (!result?.session?.access_token || !result?.session?.refresh_token) {
      throw new Error("Session access/refresh token tidak diterbitkan.");
    }
    if (result.user.email !== `usecase.${suffix}@example.com`) {
      throw new Error("User email hasil callback tidak cocok.");
    }
    if (result.user.authProvider !== "google") {
      throw new Error("authProvider harus 'google'");
    }

    // Cek di DB
    const dbUser = await basePrisma.user.findUnique({
      where: { email: `usecase.${suffix}@example.com` },
    });
    if (!dbUser) throw new Error("User baru tidak tersimpan di database.");
    createdUserIds.push(dbUser.id);

    console.log("  ✅ SUCCESS: HandleGoogleCallback sukses menjalankan pipeline end-to-end.");
    console.log(`     - User ID : ${dbUser.id}`);
    console.log(`     - Email   : ${dbUser.email}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 2]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 3: HAPPY PATH - AuthUseCases.handleGoogleCallback dengan objek parameter
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 3] Happy Path: AuthUseCases.handleGoogleCallback dengan parameter objek...");
    const oauthService = createMockOAuthService({
      profile: {
        sub: `google-uc2-sub-${suffix}`,
        email: `usecase2.${suffix}@example.com`,
        email_verified: true,
        name: "Second Test User",
        picture: "https://lh3.googleusercontent.com/a/second",
      },
    });
    const authUseCases = new AuthUseCases(authRepo, oauthService);

    const result = await authUseCases.handleGoogleCallback({
      code: "another-valid-code",
      fingerprint: { ip: "192.168.1.100", userAgent: "BrowserAgent/2.0" },
    });

    if (!result?.session?.access_token) {
      throw new Error("Token sesi tidak terbentuk");
    }

    const dbUser = await basePrisma.user.findUnique({
      where: { email: `usecase2.${suffix}@example.com` },
    });
    if (!dbUser) throw new Error("User 2 tidak tersimpan di database.");
    createdUserIds.push(dbUser.id);

    console.log("  ✅ SUCCESS: AuthUseCases berhasil menangani input format objek.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 3]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 4: NEGATIVE PATH - getGoogleAuthUrl tanpa GoogleOAuthService
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 4] Negative Path: AuthUseCases.getGoogleAuthUrl saat service tidak dikonfigurasi...");
    const authUseCases = new AuthUseCases(authRepo, null);

    let threw = false;
    try {
      authUseCases.getGoogleAuthUrl("state-test");
    } catch (err) {
      threw = true;
      if (!err.message.includes("GoogleOAuthService")) {
        throw new Error(`Pesan error tidak sesuai: ${err.message}`);
      }
    }
    if (!threw) throw new Error("Seharusnya throw error saat service null.");

    console.log("  ✅ SUCCESS: Penolakan getGoogleAuthUrl jika dependensi service belum diinject.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 4]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 5: NEGATIVE PATH - HandleGoogleCallback dengan Code Kosong
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 5] Negative Path: HandleGoogleCallback menolak authorization code kosong...");
    const oauthService = createMockOAuthService();
    const handleCallback = new HandleGoogleCallback(authRepo, oauthService);

    let threw = false;
    try {
      await handleCallback.execute("");
    } catch (err) {
      threw = true;
      if (err.statusCode !== 401) {
        throw new Error(`Expected HTTP 401, got ${err.statusCode}`);
      }
    }
    if (!threw) throw new Error("Seharusnya throw error saat code kosong.");

    console.log("  ✅ SUCCESS: Penolakan eksekusi saat code otorisasi tidak valid.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 5]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 6: NEGATIVE PATH - Kegagalan Penukaran Token di Google API
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 6] Negative Path: Propagasi error saat penukaran token Google gagal...");
    const failOAuthService = createMockOAuthService({ failExchange: true });
    const handleCallback = new HandleGoogleCallback(authRepo, failOAuthService);

    let threw = false;
    try {
      await handleCallback.execute("bad-code-123");
    } catch (err) {
      threw = true;
      if (!err.message.includes("Google token exchange failed")) {
        throw new Error(`Pesan error tidak sesuai: ${err.message}`);
      }
    }
    if (!threw) throw new Error("Seharusnya throw error saat exchange gagal.");

    console.log("  ✅ SUCCESS: Error penukaran token dari Google terpropagasi dengan benar.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 6]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 7: NEGATIVE PATH - Penolakan Akun Suspended
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 7] Negative Path: Penolakan login jika akun pengguna di-suspend di DB...");
    const suspendedEmail = `suspended.${suffix}@example.com`;
    const suspendedGoogleId = `google-suspended-sub-${suffix}`;

    const createdSuspended = await basePrisma.user.create({
      data: {
        id: crypto.randomUUID(),
        email: suspendedEmail,
        name: "Suspended User",
        googleId: suspendedGoogleId,
        authProvider: "google",
        userStatus: "SUSPENDED",
      },
    });
    createdUserIds.push(createdSuspended.id);

    const suspendedOAuthService = createMockOAuthService({
      profile: {
        sub: suspendedGoogleId,
        email: suspendedEmail,
        email_verified: true,
        name: "Suspended User",
      },
    });

    const handleCallback = new HandleGoogleCallback(authRepo, suspendedOAuthService);

    let threw = false;
    try {
      await handleCallback.execute("valid-code-for-suspended");
    } catch (err) {
      threw = true;
      if (!err.message.includes("di-suspend")) {
        throw new Error(`Pesan error tidak sesuai: ${err.message}`);
      }
    }
    if (!threw) throw new Error("Seharusnya ditolak karena akun suspended.");

    console.log("  ✅ SUCCESS: Akun berstatus SUSPENDED ditolak masuk saat OAuth callback.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 7]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 8: NEGATIVE PATH - Profil Google Email Belum Verified (Task T-3.1)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 8] Negative Path: Profil Google dengan email belum verified ditolak...");
    let repoCalled = false;
    const mockRepo = {
      handleGoogleAuth: async () => {
        repoCalled = true;
      },
    };

    const unverifiedOAuthService = {
      exchangeCodeForTokens: async () => ({ access_token: "mock-access-token" }),
      getUserInfo: async () => ({
        googleId: "unverified-google-id-123",
        email: "unverified@example.com",
        name: "Unverified User",
        picture: null,
        isVerified: false, // Email belum diverifikasi di Google!
      }),
    };

    const handleCallback = new HandleGoogleCallback(mockRepo, unverifiedOAuthService);

    let threw = false;
    try {
      await handleCallback.execute("valid-code-for-unverified");
    } catch (err) {
      threw = true;
      if (err.code !== "EMAIL_NOT_VERIFIED") {
        throw new Error(`Seharusnya melempar EMAIL_NOT_VERIFIED, tapi mendapat: ${err.code} - ${err.message}`, { cause: err });
      }
    }

    if (!threw) throw new Error("Seharusnya melempar error saat isVerified false.");
    if (repoCalled) throw new Error("Repository tidak boleh dipanggil jika email Google belum verified.");

    console.log("  ✅ SUCCESS: Profil Google belum verified berhasil ditolak dengan EMAIL_NOT_VERIFIED.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 8]:", err.message);
  }

  // Cleanup DB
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
  console.log(`📊 HASIL TEST TASK T-13: ${passedCount}/${totalTests} TESTS BERHASIL`);
  console.log("=======================================================\n");

  if (passedCount !== totalTests) {
    process.exit(1);
  }

  process.exit(0);
}

runT13Tests().catch((err) => {
  console.error("CRITICAL ERROR DALAM TEST T-13:", err);
  process.exit(1);
});
