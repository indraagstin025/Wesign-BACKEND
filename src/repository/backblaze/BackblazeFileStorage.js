import {
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import path from "path";
import crypto from "crypto";
import backblazeClient, { backblazeBucket } from "../../config/backblazeClient.js";
import CommonError from "../../errors/CommonError.js";
import { withNetworkRetry } from "../../utils/networkRetry.js";
import logger from "../../utils/logger.js";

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
 *
 * [BE-27] Retry logic di-extract ke `utils/networkRetry.js` supaya konsisten
 *   dengan SupabaseFileStorage. Sebelumnya `_withRetry` private di sini
 *   (50+ LOC duplikat).
 */
class BackblazeFileStorage {
  constructor(client = backblazeClient, bucket = backblazeBucket) {
    this.client = client;
    this.bucket = bucket;
  }

  /**
   * @description Upload file umum ke Backblaze B2 (with Retry).
   */
  async uploadFile(filePath, buffer, contentType) {
    try {
      return await withNetworkRetry(
        async () => {
          await this.client.send(
            new PutObjectCommand({
              Bucket: this.bucket,
              Key: filePath,
              Body: buffer,
              ContentType: contentType,
            })
          );
          return filePath;
        },
        { label: "Backblaze upload", maxRetries: 3 }
      );
    } catch (err) {
      const status = err?.$metadata?.httpStatusCode;
      if (status && [502, 503, 504].includes(status)) {
        throw CommonError.ServiceUnavailable(
          "Layanan Storage sedang sibuk. Silakan coba sebentar lagi."
        );
      }
      throw CommonError.InternalServerError(
        `Gagal upload ke Backblaze: ${err?.message || "unknown error"}`
      );
    }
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
   * @description Generate presigned URL untuk direct upload (HTTP PUT) dari browser ke Backblaze B2.
   * @param {string} filePath - Key/path objek di bucket.
   * @param {string} [contentType="application/pdf"] - Mime type file.
   * @param {number} [expiresIn=300] - Masa berlaku URL dalam detik (default 5 menit).
   * @returns {Promise<string>} Presigned PUT URL.
   */
  async getPresignedUploadUrl(filePath, contentType = "application/pdf", expiresIn = 300) {
    const cmd = new PutObjectCommand({
      Bucket: this.bucket,
      Key: filePath,
      ContentType: contentType,
    });

    try {
      return await getSignedUrl(this.client, cmd, { expiresIn });
    } catch (err) {
      throw CommonError.InternalServerError(
        `Gagal generate presigned upload URL Backblaze: ${err.message}`
      );
    }
  }

  /**
   * @description Generate batch presigned upload URLs (misal untuk Package Upload sampai 5 file).
   * @param {Array<{ filePath: string, contentType?: string }>} items
   * @param {number} [expiresIn=300]
   * @returns {Promise<Array<{ filePath: string, uploadUrl: string }>>}
   */
  async getBatchPresignedUploadUrls(items, expiresIn = 300) {
    return Promise.all(
      items.map(async (item) => {
        const uploadUrl = await this.getPresignedUploadUrl(
          item.filePath,
          item.contentType || "application/pdf",
          expiresIn
        );
        return { filePath: item.filePath, uploadUrl };
      })
    );
  }

  /**
   * @description Cek apakah file fisik benar-benar ada di bucket Backblaze B2 (via HEAD request, 0 byte download).
   * @param {string} filePath - Key/path objek di bucket.
   * @returns {Promise<{ exists: boolean, contentLength?: number, etag?: string }>}
   */
  async checkFileExists(filePath) {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: filePath,
        })
      );
      return {
        exists: true,
        contentLength: res.ContentLength,
        etag: res.ETag,
      };
    } catch (err) {
      if (
        err?.$metadata?.httpStatusCode === 404 ||
        err?.name === "NotFound" ||
        err?.name === "NoSuchKey"
      ) {
        return { exists: false };
      }
      throw CommonError.InternalServerError(
        `Gagal memeriksa keberadaan file di Backblaze: ${err.message}`
      );
    }
  }

  /**
   * @description Download file dan kembalikan sebagai Buffer.
   */
  async downloadFileAsBuffer(filePath) {
    try {
      return await withNetworkRetry(
        async () => {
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
        },
        { label: "Backblaze download", maxRetries: 3 }
      );
    } catch (err) {
      throw CommonError.InternalServerError(
        `Gagal download dari Backblaze: ${err?.message || "unknown error"}`
      );
    }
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
      logger.warn("[Backblaze] deleteFile dipanggil dengan filePath yang tidak valid.");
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
        logger.warn(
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
