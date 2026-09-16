import { signPdfWithPrivateKey } from "../src/infrastructure/pdf/PdfCryptographicSigner.js";
import assert from "assert";
import crypto from "crypto";

async function run() {
  console.log("Menjalankan test Buffer Wipe CWE-226...");

  // Dummy inputs
  const pdfBuffer = Buffer.from("dummy pdf");
  const p12Buffer = Buffer.from("dummy p12");
  
  // Caller passes a buffer that contains a sensitive password
  const passwordString = "mySuperSecretPassword";
  const callerBuffer = Buffer.from(passwordString, "utf-8");

  try {
    // Expected to throw because dummy buffers are not valid PDFs/p12s
    await signPdfWithPrivateKey(pdfBuffer, p12Buffer, callerBuffer);
  } catch (err) {
    // Ignore error
  }

  // Caller checks if their original buffer is corrupted
  const callerStringAfter = callerBuffer.toString("utf-8");
  if (callerStringAfter === passwordString) {
    console.log("✅ [PASS] Caller buffer tetap utuh. Tidak termutasi.");
  } else {
    console.error("❌ [FAIL] Caller buffer ter-wipe/termutasi! Isinya sekarang: ", callerBuffer);
    process.exit(1);
  }
}

run();
