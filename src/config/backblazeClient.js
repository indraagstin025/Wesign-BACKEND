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

const missing = requiredEnvs.filter((k) => !process.env[k]);
if (missing.length > 0) {
  console.warn(
    `[Backblaze] Env vars belum lengkap: ${missing.join(
      ", "
    )}. Operasi storage dokumen akan gagal sampai env diisi.`
  );
}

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
});

export const backblazeBucket = process.env.B2_BUCKET_NAME;
export default backblazeClient;
