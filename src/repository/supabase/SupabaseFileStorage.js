import supabaseAdmin, { supabaseBucket } from "../../config/supabaseAdmin.js";
import path from "path";
import crypto from "crypto";
import CommonError from "../../errors/CommonError.js";
import { withNetworkRetry } from "../../utils/networkRetry.js";

/**
 * @class SupabaseFileStorage
 * @description Service untuk manajemen file menggunakan Supabase Storage.
 * Mencakup upload (dengan Retry Logic), download, delete, dan utilitas path.
 *
 * [BE-27] Retry logic di-extract ke `utils/networkRetry.js` supaya konsisten
 *   dengan BackblazeFileStorage. Sebelumnya `_uploadWithRetry` dan
 *   `_downloadWithRetry` private di sini (~70 LOC duplikat).
 */
class SupabaseFileStorage {
  /**
   * @description Upload file umum ke Supabase Storage (With Retry).
   */
  async uploadFile(filePath, buffer, contentType) {
    try {
      return await withNetworkRetry(
        async () => {
          const { error } = await supabaseAdmin.storage
            .from(supabaseBucket)
            .upload(filePath, buffer, {
              contentType,
              upsert: true,
            });

          if (error) throw error;

          return filePath;
        },
        { label: "Supabase upload", maxRetries: 3 }
      );
    } catch (err) {
      // Specific error untuk 502 Bad Gateway HTML (Supabase status sibuk)
      if (err?.message && err.message.includes("<!DOCTYPE")) {
        throw CommonError.SupabaseError(
          "Layanan Storage sedang sibuk (502 Bad Gateway). Silakan coba sebentar lagi."
        );
      }
      throw CommonError.SupabaseError(`Gagal mengunggah file: ${err.message}`);
    }
  }

  /**
   * @description Upload dokumen user ke Supabase Storage (auto-generate nama unik) + Retry.
   */
  async uploadDocument(file, userId) {
    if (!file || !userId) {
      throw new Error("File dan User ID wajib disediakan.");
    }

    const ext = path.extname(file.originalname);
    const uniqueFileName = `${crypto.randomBytes(16).toString("hex")}${ext}`;

    // Path tujuan: documents/USER_ID/file.pdf
    const filePath = `documents/${userId}/${uniqueFileName}`;

    // [TAMBAHAN] Paksa mime type jadi application/pdf jika terdeteksi octet-stream
    const contentType = file.mimetype === 'application/pdf' ? 'application/pdf' : 'application/pdf';

    return this.uploadFile(filePath, file.buffer, contentType);
  }

  /**
   * @description Upload foto profil user ke Supabase Storage + Retry.
   */
  async uploadProfilePicture(file, userId) {
    if (!file) throw new Error("File tidak ditemukan.");
    const ext = path.extname(file.originalname);
    const fileName = `profile-pictures/${userId}/${Date.now()}${ext}`;

    return this.uploadFile(fileName, file.buffer, file.mimetype);
  }

  /**
   * @description Generate signed URL untuk akses file private.
   */
  async getSignedUrl(filePath, expiresIn = 60, downloadFilename = null) {
    const options = downloadFilename ? { transform: {}, download: downloadFilename } : { transform: {} };

    const { data, error } = await supabaseAdmin.storage.from(supabaseBucket).createSignedUrl(filePath, expiresIn, options);

    if (error) {
      throw CommonError.SupabaseError(`Gagal generate signed URL: ${error.message}`);
    }

    return data.signedUrl;
  }

  /**
   * @description Download file dan mengembalikannya sebagai buffer.
   */
  async downloadFileAsBuffer(filePath) {
    try {
      const data = await withNetworkRetry(
        async () => {
          const { data, error } = await supabaseAdmin.storage.from(supabaseBucket).download(filePath);
          if (error) throw error;
          return data;
        },
        { label: "Supabase download", maxRetries: 3 }
      );

      const buffer = Buffer.from(await data.arrayBuffer());
      return buffer;
    } catch (err) {
      throw CommonError.SupabaseError(`Gagal mengunduh file: ${err.message}`);
    }
  }

  /**
   * @description Menghapus file berdasarkan relative path.
   */
  async deleteFile(filePath) {
    if (!filePath || typeof filePath !== "string") {
      console.warn("deleteFile dipanggil dengan filePath yang tidak valid.");
      return;
    }

    try {
      await withNetworkRetry(
        async () => {
          const { error } = await supabaseAdmin.storage.from(supabaseBucket).remove(filePath);
          if (error) throw error;
        },
        { label: "Supabase delete", maxRetries: 3 }
      );
    } catch (error) {
      const status = error?.status || error?.statusCode;
      const message = error?.message || "";
      if (
        status === 404 ||
        message.toLowerCase().includes("not found") ||
        message.toLowerCase().includes("does not exist")
      ) {
        console.warn(`[Supabase] deleteFile no-op (key sudah tidak ada): ${filePath}`);
        return;
      }
      throw CommonError.SupabaseError(`Supabase gagal menghapus file: ${message}`);
    }
  }
}

export default SupabaseFileStorage;
