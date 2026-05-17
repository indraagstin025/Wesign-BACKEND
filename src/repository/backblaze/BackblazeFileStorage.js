import {
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import path from "path";
import crypto from "crypto";
import backblazeClient, { backblazeBucket } from "../../config/backblazeClient.js";
import CommonError from "../../errors/CommonError.js";

/**
 * @class BackblazeFileStorage
 * @description Service untuk manajemen file DOKUMEN menggunakan Backblaze B2
 * (S3-compatible). Drop-in replacement untuk SupabaseFileStorage pada operasi
 * dokumen. Avatar/foto profil TIDAK pakai class ini — tetap pakai Supabase
 * (lihat src/repository/interface/FileStorage.js).
 *
 * API publik (dipakai service layer):
 *   - uploadFile(filePath, buffer, contentType)
 *   - uploadDocument(file, userId)
 *   - getSignedUrl(filePath, expiresIn = 60, downloadFilename = null)
 *   - downloadFileAsBuffer(filePath)
 *   - deleteFile(filePath)
 */
class BackblazeFileStorage {
  constructor(client = backblazeClient, bucket = backblazeBucket) {
    this.client = client;
    this.bucket = bucket;
  }

  /**
   * Tentukan apakah error perlu di-retry (jaringan / 5xx transient).
   */
  _isNetworkError(err) {
    if (!err) return false;
    const code = err?.$metadata?.httpStatusCode;
    if (code && [502, 503, 504].includes(code)) return true;
    const name = err.name || "";
    if (
      name === "TimeoutError" ||
      name === "NetworkingError" ||
      name === "RequestTimeout"
    ) {
      return true;
    }
    const msg = typeof err.message === "string" ? err.message : "";
    if (
      msg.includes("fetch failed") ||
      msg.includes("ECONNRESET") ||
      msg.includes("ETIMEDOUT") ||
      msg.includes("EAI_AGAIN")
    ) {
      return true;
    }
    return false;
  }

  /**
   * [INTERNAL HELPER] Wrapper retry dengan backoff linear (1s, 2s, 3s).
   * Pola sama dengan SupabaseFileStorage._uploadWithRetry untuk konsistensi.
   */
  async _withRetry(fn, label, maxRetries = 3) {
    let attempt = 0;
    let lastError = null;

    while (attempt < maxRetries) {
      try {
        if (attempt > 0) {
          console.log(`⚠️ [Backblaze] Retry ${label} #${attempt}...`);
        }
        return await fn();
      } catch (err) {
        lastError = err;
        attempt += 1;

        if (!this._isNetworkError(err)) break;

        await new Promise((resolve) =>
          setTimeout(resolve, attempt * 1000)
        );
      }
    }

    console.error(
      `❌ [Backblaze] ${label} gagal total setelah ${maxRetries}x:`,
      lastError?.message
    );

    const code = lastError?.$metadata?.httpStatusCode;
    if (code && [502, 503, 504].includes(code)) {
      throw CommonError.ServiceUnavailable(
        "Layanan Storage sedang sibuk. Silakan coba sebentar lagi."
      );
    }
    throw CommonError.InternalServerError(
      `Gagal ${label} ke Backblaze: ${lastError?.message || "unknown error"}`
    );
  }

  /**
   * @description Upload file umum ke Backblaze B2 (with Retry).
   */
  async uploadFile(filePath, buffer, contentType) {
    return this._withRetry(async () => {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: filePath,
          Body: buffer,
          ContentType: contentType,
        })
      );
      return filePath;
    }, "upload");
  }

  /**
   * @description Upload dokumen user ke Backblaze B2 (auto-generate nama unik).
   * Path: documents/<userId>/<random16hex>.<ext> — sama dengan implementasi
   * Supabase, jadi kolom DocumentVersion.url tidak perlu di-rewrite saat migrasi.
   */
  async uploadDocument(file, userId) {
    if (!file || !userId) {
      throw new Error("File dan User ID wajib disediakan.");
    }

    const ext = path.extname(file.originalname);
    const uniqueFileName = `${crypto.randomBytes(16).toString("hex")}${ext}`;

    const filePath = `documents/${userId}/${uniqueFileName}`;

    return this.uploadFile(filePath, file.buffer, "application/pdf");
  }

  /**
   * @description Generate signed URL untuk akses file private (default 60 detik).
   * Mendukung download filename kustom via Content-Disposition header.
   */
  async getSignedUrl(filePath, expiresIn = 60, downloadFilename = null) {
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: filePath,
      ...(downloadFilename
        ? {
            ResponseContentDisposition: `attachment; filename="${downloadFilename}"`,
          }
        : {}),
    });

    try {
      return await getSignedUrl(this.client, cmd, { expiresIn });
    } catch (err) {
      throw CommonError.InternalServerError(
        `Gagal generate signed URL Backblaze: ${err.message}`
      );
    }
  }

  /**
   * @description Download file dan kembalikan sebagai Buffer.
   */
  async downloadFileAsBuffer(filePath) {
    return this._withRetry(async () => {
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: filePath,
        })
      );

      const chunks = [];
      for await (const chunk of res.Body) {
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    }, "download");
  }

  /**
   * @description Hapus file berdasarkan relative path/key di bucket.
   * Tidak melempar error untuk path tidak valid (defensive, sama dengan Supabase).
   *
   * [FIX SECURITY-L7] Idempotent: bila objek sudah tidak ada (NoSuchKey / 404)
   * method mengembalikan resolve tanpa throw. Konsumen umumnya memanggil
   * deleteFile setelah update DB sukses; bila ada race / retry yang membuat
   * objek hilang duluan, error 404 bukan masalah operasional. Error lain
   * (network, ACL, server) tetap dilempar agar caller tahu cleanup belum
   * tuntas dan bisa di-retry / log.
   */
  async deleteFile(filePath) {
    if (!filePath || typeof filePath !== "string") {
      console.warn("[Backblaze] deleteFile dipanggil dengan filePath yang tidak valid.");
      return;
    }

    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: filePath,
        })
      );
    } catch (err) {
      // [FIX SECURITY-L7] AWS S3 menganggap DeleteObject pada key yang tidak
      // ada sebagai sukses (200, no-op). Backblaze B2 S3-compatible ada kasus
      // yang melempar `NoSuchKey` / 404 — kita anggap sukses (idempotent).
      const status = err?.$metadata?.httpStatusCode;
      if (err?.name === "NoSuchKey" || err?.Code === "NoSuchKey" || status === 404) {
        console.warn(
          `[Backblaze] deleteFile no-op (key sudah tidak ada): ${filePath}`
        );
        return;
      }
      throw CommonError.InternalServerError(
        `Backblaze gagal menghapus file: ${err.message}`
      );
    }
  }
}

export default BackblazeFileStorage;
