import crypto from 'crypto';
import CommonError from '../errors/CommonError.js';

/**
 * @class SignatureAssetService
 * @description Service untuk mengelola saved signature assets (TTD, paraf, stamp, text, date).
 * Upload image ke Backblaze, simpan metadata ke DB.
 */
export class SignatureAssetService {
  constructor(signatureAssetRepository, fileStorage) {
    this.repo = signatureAssetRepository;
    this.fileStorage = fileStorage;
  }

  /**
   * Upload asset baru.
   * @param {string} userId
   * @param {object} data - { image (base64), type, label, isDefault, metadata }
   */
  async uploadAsset(userId, { image, type, label, isDefault, metadata }) {
    const VALID_TYPES = ['signature', 'initial', 'stamp', 'text', 'date'];
    if (!VALID_TYPES.includes(type)) {
      throw CommonError.BadRequest(`Tipe asset tidak valid: ${type}`);
    }

    // Limit: max 10 per tipe
    const count = await this.repo.countByUserAndType(userId, type);
    if (count >= 10) {
      throw CommonError.BadRequest(`Batas maksimal 10 asset per tipe tercapai.`);
    }

    // Decode base64 → buffer
    if (!image || !image.startsWith('data:image/')) {
      throw CommonError.BadRequest('Format gambar tidak valid. Harus berupa base64 data URL.');
    }

    const matches = image.match(/^data:image\/(png|jpeg|jpg|svg\+xml);base64,(.+)$/);
    if (!matches) {
      throw CommonError.BadRequest('Format base64 tidak valid.');
    }

    const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1].replace('+xml', '');
    const buffer = Buffer.from(matches[2], 'base64');

    // Validasi ukuran (max 2MB)
    if (buffer.length > 2 * 1024 * 1024) {
      throw CommonError.BadRequest('Ukuran gambar melebihi 2MB.');
    }

    // Upload ke Backblaze
    const uniqueName = `${type}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
    const storageKey = `signatures/${userId}/${uniqueName}`;

    await this.fileStorage.uploadFile(storageKey, buffer, `image/${matches[1]}`);
    
    // Generate signed URL (long expiry: 7 days)
    const imageUrl = await this.fileStorage.getSignedUrl(storageKey, 7 * 24 * 60 * 60);

    // Jika isDefault atau pertama kali, set sebagai default
    const shouldBeDefault = isDefault !== false || count === 0;

    // [H-8] Un-set semua default lama untuk type ini sebelum create yang baru.
    // Sebelumnya pakai `setDefault(null, userId, type)` yang throw error karena
    // method butuh `id` non-null — error di-swallow dengan `.catch(() => {})`,
    // sehingga aksi un-set TIDAK terjadi → bisa muncul 2+ row dengan
    // `isDefault: true` per type.
    if (shouldBeDefault) {
      await this.repo.unsetDefaults(userId, type);
    }

    // Simpan ke DB
    const asset = await this.repo.create({
      userId,
      type,
      imageUrl,
      storageKey,
      label: label || null,
      isDefault: shouldBeDefault,
      metadata: metadata || undefined,
    });

    return asset;
  }

  /**
   * List semua assets milik user (refresh signed URLs).
   */
  async getAssets(userId, type = null) {
    const assets = await this.repo.findByUser(userId, type);
    
    // Refresh signed URLs (karena bisa expire)
    const refreshed = await Promise.all(assets.map(async (asset) => {
      try {
        const freshUrl = await this.fileStorage.getSignedUrl(asset.storageKey, 7 * 24 * 60 * 60);
        return { ...asset, imageUrl: freshUrl };
      } catch {
        return asset; // Fallback ke URL lama jika gagal
      }
    }));

    return refreshed;
  }

  /**
   * Hapus asset (juga hapus file dari Backblaze).
   */
  async deleteAsset(userId, assetId) {
    const asset = await this.repo.findById(assetId);
    if (!asset) throw CommonError.NotFound('Asset tidak ditemukan.');
    if (asset.userId !== userId) throw CommonError.Forbidden('Anda tidak memiliki akses ke asset ini.');

    // Hapus dari storage
    try {
      await this.fileStorage.deleteFile(asset.storageKey);
    } catch (err) {
      console.warn(`[SignatureAssetService] Gagal hapus file dari storage: ${err.message}`);
    }

    // Hapus dari DB
    await this.repo.delete(assetId);
    return { message: 'Asset berhasil dihapus.' };
  }

  /**
   * Set asset sebagai default.
   */
  async setDefault(userId, assetId) {
    const asset = await this.repo.findById(assetId);
    if (!asset) throw CommonError.NotFound('Asset tidak ditemukan.');
    if (asset.userId !== userId) throw CommonError.Forbidden('Anda tidak memiliki akses ke asset ini.');

    const updated = await this.repo.setDefault(assetId, userId, asset.type);
    return updated;
  }
}
