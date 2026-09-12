import path from "path";
// Pastikan path ini benar mengarah ke file config Anda
import supabaseAdmin, { supabaseBucket } from "../../config/supabaseAdmin.js";
import CommonError from '../../errors/CommonError.js';

/**
 * @description Abstraksi untuk operasi penyimpanan file PROFIL PENGGUNA.
 * MENGGUNAKAN SUPABASE ADMIN (SERVICE ROLE) UNTUK BYPASS RLS.
 */
class SupabaseAvatarStorage {
  /**
   * Membuat instance SupabaseAvatarStorage.
   */
  constructor() {
    this.supabase = supabaseAdmin;
    this.bucketName = supabaseBucket || process.env.SUPABASE_BUCKET || "WESIGN";
  }

  /**
   * Generate signed URL untuk akses file private.
   */
  async getSignedUrl(filePath, expiresIn = 3600) {
    if (!filePath) return null;

    const { data, error } = await this.supabase.storage
        .from(this.bucketName)
        .createSignedUrl(filePath, expiresIn);

    if (error) {
      console.error("Gagal generate signed URL:", error.message);
      throw CommonError.SupabaseError(`Gagal generate signed URL: ${error.message}`);
    }
    return data.signedUrl;
  }

  /**
   * Mendapatkan Public URL (Link Bersih).
   */
  getPublicUrl(filePath) {
    if (!filePath) return null;

    const { data } = this.supabase.storage
        .from(this.bucketName)
        .getPublicUrl(filePath);

    return data.publicUrl;
  }

  /**
   * Upload foto profil ke bucket Supabase dari env.
   */
  async uploadProfilePicture(file, userId) {
    if (!file) throw CommonError.BadRequest("File untuk diunggah tidak ditemukan.");

    const ext = path.extname(file.originalname);
    const fileName = `${Date.now()}${ext}`;

    const filePath = `${userId}/${fileName}`;

    // Upload file
    const { error } = await this.supabase.storage
        .from(this.bucketName)
        .upload(filePath, file.buffer, {
          contentType: file.mimetype,
          upsert: true,
        });

    if (error) {
      console.error("Supabase Storage Error:", error);
      throw CommonError.SupabaseError(`Gagal upload foto profil ke Supabase: ${error.message}`);
    }

    return filePath;
  }

  /**
   * Hapus file dari storage.
   */
  async deleteFile(filePath) {
    if (!filePath || typeof filePath !== "string") return;

    const { error } = await this.supabase.storage
        .from(this.bucketName)
        .remove([filePath]);

    if (error) {
      throw CommonError.SupabaseError(`Gagal hapus file di Supabase: ${error.message}`);
    }
  }
}

export default SupabaseAvatarStorage;
