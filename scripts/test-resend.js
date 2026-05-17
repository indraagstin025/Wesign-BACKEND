/**
 * Script untuk test apakah RESEND_API_KEY sudah terbaca dan bisa kirim email.
 *
 * Jalankan: node scripts/test-resend.js
 */
import "dotenv/config";

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM_EMAIL = process.env.RESEND_FROM_EMAIL;

console.log("─────────────────────────────────────────");
console.log("🔍 Cek Environment Variables Resend");
console.log("─────────────────────────────────────────");
console.log(`RESEND_API_KEY   : ${RESEND_API_KEY ? `✅ Terbaca (${RESEND_API_KEY.substring(0, 8)}...)` : "❌ TIDAK DITEMUKAN"}`);
console.log(`RESEND_FROM_EMAIL: ${RESEND_FROM_EMAIL ? `✅ ${RESEND_FROM_EMAIL}` : "❌ TIDAK DITEMUKAN"}`);
console.log("─────────────────────────────────────────");

if (!RESEND_API_KEY || !RESEND_FROM_EMAIL) {
  console.error("\n⚠️  Pastikan RESEND_API_KEY dan RESEND_FROM_EMAIL sudah ada di file .env");
  process.exit(1);
}

// Test kirim email ke Resend API
console.log("\n📧 Mengirim test email...\n");

try {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: RESEND_FROM_EMAIL,
      to: "delivered@resend.dev", // Alamat test bawaan Resend (selalu sukses)
      subject: "[DigiSign] Test Email - Resend Connected ✅",
      html: "<h2>Resend berhasil terhubung!</h2><p>Email ini dikirim dari backend DigiSign sebagai test koneksi.</p>",
    }),
  });

  const data = await response.json();

  if (response.ok) {
    console.log("✅ EMAIL BERHASIL DIKIRIM!");
    console.log(`   ID: ${data.id}`);
    console.log("\n🎉 Resend sudah siap digunakan.\n");
  } else {
    console.error("❌ GAGAL KIRIM EMAIL:");
    console.error(`   Status: ${response.status}`);
    console.error(`   Error:`, data);
    console.error("\n💡 Cek apakah API key benar dan belum expired.\n");
    process.exit(1);
  }
} catch (err) {
  console.error("❌ Network error:", err.message);
  process.exit(1);
}
