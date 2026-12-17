// File: workers/pdfSigningThread.js
//
// Worker thread script untuk menjalankan PDF signing.
//
// Worker thread ini di-spawn oleh `pdfSigningThreadPool` di main worker
// service. Tidak diakses langsung. Komunikasi via `parentPort.postMessage`:
//
//   Main thread → worker:
//     { type: "run", jobId, payload }
//
//   Worker → main thread:
//     { type: "result", jobId, result }     // sukses
//     { type: "error", jobId, error }       // gagal — error sudah di-serialize
//     { type: "ready" }                     // dikirim setelah inisialisasi
//
// Worker thread melakukan download/upload sendiri ke Backblaze + DB read
// (versionRepository) supaya main thread tidak perlu mengirim Buffer PDF
// besar antar-thread (lihat dokumen design "Worker Thread Strategy").

import "dotenv/config";
import { parentPort, threadId } from "worker_threads";
import { PrismaClient } from "@prisma/client";

import { signPdfDocument } from "../infrastructure/pdf/PdfSigningCore.js";
import { applySoftDeleteExtension } from "../infrastructure/prisma/softDeleteMiddleware.js";
import { PrismaVersionRepository } from "../repository/prisma/PrismaVersionRepository.js";
import BackblazeFileStorage from "../repository/backblaze/BackblazeFileStorage.js";
import { Hasher } from "../infrastructure/hashing/Hasher.js";
import { AuditTrailUploader } from "../infrastructure/pdf/AuditTrailUploader.js";

if (!parentPort) {
  // Diimport langsung tanpa Worker — ini error pemakaian.
  console.error("[pdfSigningThread] modul ini hanya boleh dijalankan sebagai Worker.");
  process.exit(1);
}

// Lazy Prisma fallback HANYA dipakai jika payload tidak menyertakan `sourceVersion`
// pre-fetched dari main thread (menghilangkan ekstra Prisma connection pool per thread).
let lazyBasePrisma = null;
let lazyVersionRepository = null;

function getFallbackVersionRepository() {
  if (!lazyVersionRepository) {
    lazyBasePrisma = new PrismaClient();
    const extendedPrisma = applySoftDeleteExtension(lazyBasePrisma);
    lazyVersionRepository = new PrismaVersionRepository(extendedPrisma);
  }
  return lazyVersionRepository;
}

const fileStorage = new BackblazeFileStorage();
const hasher = new Hasher();
const auditTrailUploader = new AuditTrailUploader(fileStorage);

/**
 * Serialize Error menjadi plain object untuk dikirim antar thread.
 * Struktur ini dibaca oleh `pdfSigningThreadPool` untuk menentukan apakah
 * error transient (retry-able) atau permanent.
 */
function serializeError(err) {
  if (!err) return { name: "Error", message: "unknown" };
  return {
    name: err.name || "Error",
    code: err.code || null,
    statusCode: err.statusCode || null,
    message: err.message || String(err),
    stack: err.stack || null,
  };
}

parentPort.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "shutdown") {
    if (lazyBasePrisma) {
      try {
        await lazyBasePrisma.$disconnect();
      } catch {
        // best-effort
      }
      lazyBasePrisma = null;
      lazyVersionRepository = null;
    }
    process.exit(0);
    return;
  }

  if (msg.type !== "run") return;

  const { jobId, payload } = msg;
  const startedAt = Date.now();

  try {
    if (!payload || typeof payload !== "object") {
      throw new Error("payload tidak valid (harus objek).");
    }
    const {
      documentVersionId,
      signaturesToEmbed,
      options,
      storageKeys,
      sourceVersion = null,
    } = payload;

    const result = await signPdfDocument(
      {
        versionRepository: sourceVersion ? null : getFallbackVersionRepository(),
        fileStorage,
        hasher,
        auditTrailUploader,
        logContext: { threadId, jobId },
      },
      {
        documentVersionId,
        signaturesToEmbed,
        options: options || {},
        storageKeys: storageKeys || {},
        sourceVersion,
      },
    );

    parentPort.postMessage({
      type: "result",
      jobId,
      result,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    parentPort.postMessage({
      type: "error",
      jobId,
      error: serializeError(err),
      durationMs: Date.now() - startedAt,
    });
  }
});

parentPort.postMessage({ type: "ready", threadId });
