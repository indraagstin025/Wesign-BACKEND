import { S3Client } from "@aws-sdk/client-s3";
import "dotenv/config.js";

/**
 * @file backblazeClient.js
 * @description Inisialisasi S3 Client untuk Backblaze B2 (S3-compatible).
 * Khusus untuk file DOKUMEN. Avatar/foto profil tetap memakai Supabase Storage
 * (lihat src/repository/interface/FileStorage.js).
 *
 * Env vars yang dibutuhkan:
 *   - B2_ENDPOINT          (mis: https://s3.us-west-004.backblazeb2.com)
 *   - B2_REGION            (mis: us-west-004)
 *   - B2_BUCKET_NAME       (mis: wesign-documents)
 *   - B2_KEY_ID            (Application Key ID dari Backblaze)
 *   - B2_APPLICATION_KEY   (Application Key)
 *   - B2_FORCE_PATH_STYLE  (opsional, default "true")
 */

const requiredEnvs = [
  "B2_ENDPOINT",
  "B2_REGION",
  "B2_BUCKET_NAME",
  "B2_KEY_ID",
  "B2_APPLICATION_KEY",
];

// [P1-04] Fail-fast: throw saat module load jika credentials kurang,
// konsisten dengan pattern authMiddleware.js. Mencegah aplikasi start
// normal tapi semua operasi storage gagal di runtime dengan error ambigu.
const missing = requiredEnvs.filter((k) => !process.env[k]);
if (missing.length > 0) {
  throw new Error(
    `[Backblaze] Konfigurasi tidak lengkap: ${missing.join(", ")}. ` +
    `Set environment variables tersebut sebelum memulai aplikasi.`
  );
}

const connectionTimeout = Math.max(1000, Number(process.env.B2_CONNECT_TIMEOUT_MS) || 5000);
const requestTimeout = Math.max(5000, Number(process.env.B2_REQUEST_TIMEOUT_MS) || 60000);

const backblazeClient = new S3Client({
  region: process.env.B2_REGION,
  endpoint: process.env.B2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.B2_KEY_ID,
    secretAccessKey: process.env.B2_APPLICATION_KEY,
  },
  forcePathStyle:
    process.env.B2_FORCE_PATH_STYLE === undefined
      ? true
      : process.env.B2_FORCE_PATH_STYLE === "true",
  requestHandler: {
    connectionTimeout,
    requestTimeout,
  },
});

export const backblazeBucket = process.env.B2_BUCKET_NAME;
export default backblazeClient;
