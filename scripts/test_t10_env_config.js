// scripts/test_t10_env_config.js
import 'dotenv/config';

async function runEnvConfigTests() {
  console.log("\n=======================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-10: ENVIRONMENT CONFIG GOOGLE OAUTH");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 4;

  // TEST 1: Happy Path - GOOGLE_CLIENT_ID
  try {
    console.log("▶️ [TEST 1] Happy Path: GOOGLE_CLIENT_ID terdefinisi dan valid format");
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId || clientId.length < 10 || !clientId.includes(".apps.googleusercontent.com")) {
      throw new Error(`GOOGLE_CLIENT_ID tidak valid atau belum diatur: '${clientId}'`);
    }
    console.log("   ✅ GOOGLE_CLIENT_ID terdefinisi dengan format valid Google OAuth Client.");
    passedCount++;
  } catch (err) {
    console.error("   ❌ [TEST 1 FAILED]:", err.message);
  }

  // TEST 2: Happy Path - GOOGLE_CLIENT_SECRET
  try {
    console.log("\n▶️ [TEST 2] Happy Path: GOOGLE_CLIENT_SECRET terdefinisi");
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    if (!clientSecret || clientSecret.length < 8) {
      throw new Error("GOOGLE_CLIENT_SECRET kosong atau terlalu pendek.");
    }
    console.log("   ✅ GOOGLE_CLIENT_SECRET terdefinisi.");
    passedCount++;
  } catch (err) {
    console.error("   ❌ [TEST 2 FAILED]:", err.message);
  }

  // TEST 3: Happy Path - GOOGLE_CALLBACK_URL
  try {
    console.log("\n▶️ [TEST 3] Happy Path: GOOGLE_CALLBACK_URL terdefinisi sebagai URL yang valid");
    const callbackUrl = process.env.GOOGLE_CALLBACK_URL;
    if (!callbackUrl) throw new Error("GOOGLE_CALLBACK_URL kosong.");
    const parsed = new URL(callbackUrl);
    if (!parsed.protocol.startsWith("http") || !parsed.pathname.includes("/callback")) {
      throw new Error(`GOOGLE_CALLBACK_URL format tidak valid: ${callbackUrl}`);
    }
    console.log(`   ✅ GOOGLE_CALLBACK_URL terverifikasi valid: ${callbackUrl}`);
    passedCount++;
  } catch (err) {
    console.error("   ❌ [TEST 3 FAILED]:", err.message);
  }

  // TEST 4: Negative Path - Validation helper detects missing env
  try {
    console.log("\n▶️ [TEST 4] Negative Path: Fungsi validasi mendeteksi jika konfigurasi Google OAuth kosong");
    const validateGoogleOAuthConfig = (env) => {
      const missing = [];
      if (!env.GOOGLE_CLIENT_ID) missing.push("GOOGLE_CLIENT_ID");
      if (!env.GOOGLE_CLIENT_SECRET) missing.push("GOOGLE_CLIENT_SECRET");
      if (!env.GOOGLE_CALLBACK_URL) missing.push("GOOGLE_CALLBACK_URL");
      if (missing.length > 0) {
        throw new Error(`Konfigurasi Google OAuth tidak lengkap: ${missing.join(", ")}`);
      }
      return true;
    };

    let caughtError = false;
    try {
      validateGoogleOAuthConfig({});
    } catch (err) {
      caughtError = true;
      if (!err.message.includes("GOOGLE_CLIENT_ID")) {
        throw new Error(`Pesan error validasi tidak menyebutkan env yang hilang: ${err.message}`);
      }
    }

    if (!caughtError) {
      throw new Error("Validasi gagal mendeteksi env yang hilang.");
    }

    console.log("   ✅ Validasi berhasil mendeteksi dan menolak environment konfigurasi yang kosong.");
    passedCount++;
  } catch (err) {
    console.error("   ❌ [TEST 4 FAILED]:", err.message);
  }

  console.log("\n=======================================================");
  console.log(`📊 HASIL TEST TASK T-10: ${passedCount}/${totalTests} TESTS BERHASIL`);
  console.log("=======================================================\n");

  if (passedCount === totalTests) {
    console.log("🎉 SEMUA TEST TASK T-10 BERHASIL DILALUI!");
    process.exit(0);
  } else {
    console.error("❌ BEBERAPA TEST GAGAL!");
    process.exit(1);
  }
}

runEnvConfigTests().catch((e) => {
  console.error("Fatal error:", e);
  process.exit(1);
});
