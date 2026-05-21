/**
 * @file scripts/smoke-test-backblaze.js
 * @description Smoke test end-to-end untuk BackblazeFileStorage.
 * Tidak mengubah data produksi — semua operasi pakai key acak di prefix
 * `_smoke-test/<timestamp>/...` yang dihapus di akhir.
 *
 * CARA JALAN:
 *   1. Pastikan env B2_* sudah terisi di .env (lihat src/config/backblazeClient.js).
 *   2. Dari root repo:
 *        node scripts/smoke-test-backblaze.js
 *
 * Apa yang dites (4 langkah):
 *   1. uploadFile      -> upload PDF dummy ke bucket
 *   2. getSignedUrl    -> generate signed URL, HTTP GET, cek 200 + payload sama
 *   3. downloadFileAsBuffer -> download balik via SDK, cek byte-for-byte
 *   4. deleteFile      -> hapus file, GET signed URL lagi, cek 404 / akses hilang
 *
 * Exit code 0 = semua PASS, 1 = ada FAIL.
 */

import crypto from "crypto";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

// =========================================================================
// Resolve project root relatif ke lokasi script ini (bukan ke cwd).
// Script ini berada di <root>/scripts/, jadi root = parent dari __dirname.
// Ini bikin script bisa dijalankan dari folder mana pun (root, scripts/, dll).
// =========================================================================
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");

// Project ini default pakai `.env.development` di scripts npm `dev`
// (lihat package.json). Standard `import "dotenv/config"` cuma cari `.env`.
// Coba berurutan dari yang paling spesifik ke paling umum:
const ENV_CANDIDATES = [".env.development", ".env.local", ".env"];

let loadedEnvFile = null;
for (const name of ENV_CANDIDATES) {
  const candidate = path.join(PROJECT_ROOT, name);
  if (fs.existsSync(candidate)) {
    dotenv.config({ path: candidate });
    loadedEnvFile = candidate;
    break;
  }
}

if (loadedEnvFile) {
  console.log(`[env] loaded from: ${loadedEnvFile}`);
} else {
  console.log(
    `[env] tidak menemukan file env di ${PROJECT_ROOT} (cari: ${ENV_CANDIDATES.join(", ")})`,
  );
}

// PENTING: import modul yang baca process.env HARUS setelah dotenv.config().
// Pakai dynamic import supaya modul backblaze dimuat setelah env terload.
const { default: BackblazeFileStorage } = await import(
  "../src/repository/backblaze/BackblazeFileStorage.js"
);
const backblazeModule = await import("../src/config/backblazeClient.js");
const backblazeClient = backblazeModule.default;
const { backblazeBucket } = backblazeModule;

// ===========================================================================
// Helpers
// ===========================================================================

const C = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  bold: "\x1b[1m",
};

const results = [];

function pass(label, detail = "") {
  results.push({ label, status: "PASS", detail });
  console.log(`${C.green}✓ PASS${C.reset}  ${label}${detail ? ` — ${detail}` : ""}`);
}

function fail(label, detail = "") {
  results.push({ label, status: "FAIL", detail });
  console.log(`${C.red}✗ FAIL${C.reset}  ${label}${detail ? ` — ${detail}` : ""}`);
}

function step(msg) {
  console.log(`\n${C.bold}${C.cyan}→ ${msg}${C.reset}`);
}

/**
 * Dummy PDF minimal yang valid (~1KB). Cukup untuk smoke test.
 * Tidak butuh PDFKit / pdf-lib biar script standalone.
 */
function makeDummyPdfBuffer() {
  const pdf = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>
endobj
4 0 obj
<< /Length 44 >>
stream
BT /F1 24 Tf 100 700 Td (Smoke test OK) Tj ET
endstream
endobj
xref
0 5
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000186 00000 n 
trailer
<< /Size 5 /Root 1 0 R >>
startxref
274
%%EOF
`;
  return Buffer.from(pdf, "utf-8");
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

// ===========================================================================
// Pre-flight env check
// ===========================================================================

const requiredEnvs = [
  "B2_ENDPOINT",
  "B2_REGION",
  "B2_BUCKET_NAME",
  "B2_KEY_ID",
  "B2_APPLICATION_KEY",
];

const missingEnvs = requiredEnvs.filter((k) => !process.env[k]);
if (missingEnvs.length > 0) {
  console.log(`${C.red}${C.bold}ENV B2 belum lengkap:${C.reset} ${missingEnvs.join(", ")}`);
  console.log("Isi dulu di .env, lalu jalankan ulang.");
  process.exit(1);
}

console.log(`${C.bold}=== Backblaze B2 Smoke Test ===${C.reset}`);
console.log(`Endpoint : ${process.env.B2_ENDPOINT}`);
console.log(`Region   : ${process.env.B2_REGION}`);
console.log(`Bucket   : ${backblazeBucket}`);
console.log(`Key ID   : ${process.env.B2_KEY_ID.slice(0, 8)}...`);

// ===========================================================================
// Test runner
// ===========================================================================

(async () => {
  const storage = new BackblazeFileStorage();

  const stamp = Date.now();
  const filePath = `_smoke-test/${stamp}/${crypto.randomBytes(8).toString("hex")}.pdf`;
  const inputBuffer = makeDummyPdfBuffer();
  const inputHash = sha256(inputBuffer);

  console.log(`Test path: ${C.yellow}${filePath}${C.reset}`);
  console.log(`Input size: ${inputBuffer.length} bytes  sha256=${inputHash.slice(0, 16)}...`);

  let uploaded = false;

  // -------------------------------------------------------------------------
  // 1. uploadFile
  // -------------------------------------------------------------------------
  step("[1/4] uploadFile()");
  try {
    const returned = await storage.uploadFile(filePath, inputBuffer, "application/pdf");
    if (returned !== filePath) {
      fail("uploadFile", `return value tidak sesuai: ${returned}`);
    } else {
      pass("uploadFile", `return path = ${returned}`);
      uploaded = true;
    }
  } catch (err) {
    fail("uploadFile", `error: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // 2. getSignedUrl + HTTP GET
  // -------------------------------------------------------------------------
  step("[2/4] getSignedUrl() + fetch");
  if (!uploaded) {
    fail("getSignedUrl", "skip — upload gagal");
  } else {
    try {
      const url = await storage.getSignedUrl(filePath, 60);
      if (!url || !url.startsWith("http")) {
        fail("getSignedUrl", `URL tidak valid: ${url}`);
      } else {
        pass("getSignedUrl.generate", `url valid (${url.slice(0, 60)}...)`);

        const res = await fetch(url);
        if (!res.ok) {
          fail("getSignedUrl.fetch", `HTTP ${res.status} ${res.statusText}`);
        } else {
          const fetched = Buffer.from(await res.arrayBuffer());
          const fetchedHash = sha256(fetched);
          if (fetchedHash !== inputHash) {
            fail(
              "getSignedUrl.payload-match",
              `hash mismatch (input=${inputHash.slice(0, 16)} fetched=${fetchedHash.slice(0, 16)})`,
            );
          } else {
            pass("getSignedUrl.fetch", `HTTP 200, ${fetched.length} bytes, hash match`);
          }
        }
      }
    } catch (err) {
      fail("getSignedUrl", `error: ${err.message}`);
    }
  }

  // -------------------------------------------------------------------------
  // 3. downloadFileAsBuffer
  // -------------------------------------------------------------------------
  step("[3/4] downloadFileAsBuffer()");
  if (!uploaded) {
    fail("downloadFileAsBuffer", "skip — upload gagal");
  } else {
    try {
      const downloaded = await storage.downloadFileAsBuffer(filePath);
      const downloadedHash = sha256(downloaded);
      if (!Buffer.isBuffer(downloaded)) {
        fail("downloadFileAsBuffer", `bukan Buffer: ${typeof downloaded}`);
      } else if (downloadedHash !== inputHash) {
        fail(
          "downloadFileAsBuffer",
          `hash mismatch (input=${inputHash.slice(0, 16)} downloaded=${downloadedHash.slice(0, 16)})`,
        );
      } else {
        pass(
          "downloadFileAsBuffer",
          `Buffer ${downloaded.length} bytes, hash match`,
        );
      }
    } catch (err) {
      fail("downloadFileAsBuffer", `error: ${err.message}`);
    }
  }

  // -------------------------------------------------------------------------
  // 4. deleteFile + verify hilang
  // -------------------------------------------------------------------------
  step("[4/4] deleteFile() + verify hilang");
  if (!uploaded) {
    fail("deleteFile", "skip — upload gagal");
  } else {
    try {
      await storage.deleteFile(filePath);
      pass("deleteFile", "tidak throw");

      // Setelah delete, signed URL lama masih valid (URL signing hanya
      // memverifikasi signature, bukan eksistensi objek), tapi GET-nya
      // harus 404 / NoSuchKey karena objek sudah hilang.
      try {
        const buf = await storage.downloadFileAsBuffer(filePath);
        fail(
          "deleteFile.verify",
          `objek masih bisa di-download (${buf.length} bytes)`,
        );
      } catch (err) {
        const msg = (err.message || "").toLowerCase();
        const isNotFound =
          msg.includes("nosuchkey") ||
          msg.includes("not found") ||
          msg.includes("404") ||
          msg.includes("does not exist");
        if (isNotFound) {
          pass("deleteFile.verify", "objek hilang (download menolak — sesuai harapan)");
        } else {
          fail(
            "deleteFile.verify",
            `download gagal tapi bukan NotFound: ${err.message}`,
          );
        }
      }
    } catch (err) {
      fail("deleteFile", `error: ${err.message}`);
    }
  }

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = results.filter((r) => r.status === "FAIL").length;

  console.log(`\n${C.bold}=== SUMMARY ===${C.reset}`);
  console.log(
    `${C.green}PASS: ${passed}${C.reset}   ${failed > 0 ? C.red : ""}FAIL: ${failed}${C.reset}`,
  );

  // Tutup S3 client (best effort) supaya proses keluar bersih.
  try {
    backblazeClient.destroy();
  } catch {
    /* ignore */
  }

  process.exit(failed > 0 ? 1 : 0);
})().catch((err) => {
  console.error(`${C.red}${C.bold}FATAL${C.reset}`, err);
  process.exit(2);
});
