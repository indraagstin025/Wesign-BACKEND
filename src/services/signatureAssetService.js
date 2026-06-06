import crypto from 'node:crypto';
import CommonError from '../errors/CommonError.js';
import { cacheAside, invalidate } from '../lib/cache.js';
import { compressSignatureAsset } from '../infrastructure/image/imageCompressor.js';

/**
 * Cache signed URL untuk mengurangi cost regenerasi presigned URL setiap GET assets.
 *
 * [H-7] Sebelumnya `getAssets` regenerate signed URL untuk semua asset di setiap
 * request — untuk user dengan 30+ asset, itu 30+ HMAC computations per request.
 *
 * [Redis P1-2] Sebelumnya pakai in-memory `Map` (single-instance only).
 * Sekarang pakai Redis cacheAside helper:
 * - Multi-instance: signed URL yang di-generate instance A bisa dipakai
 *   instance B (hemat HMAC compute lintas-cluster)
 * - Auto-expire via Redis TTL (tidak perlu manual cleanup)
 * - Graceful fallback: kalau Redis down, fn() langsung di-call tanpa cache
 *
 * Cache TTL 24 jam (storage URL TTL = 7 hari, jadi cache 24h selalu valid
 * — tidak akan return URL yang sudah expired).
 *
 * Key pattern: `signurl:asset:{storageKey}`
 */
const SIGNED_URL_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 hari (sama dengan upload)
const CACHE_TTL_SECONDS = 24 * 60 * 60; // 24 jam

const cacheKeyForAsset = (storageKey) => `signurl:asset:${storageKey}`;

const VALID_SIGNATURE_ASSET_TYPES = Object.freeze(['signature', 'initial', 'stamp', 'text', 'date']);
const MAX_ASSET_PER_TYPE = 10;
const MAX_ASSET_INPUT_BYTES = 2 * 1024 * 1024; // 2MB

const getCachedSignedUrl = async (fileStorage, storageKey) => {
  return cacheAside(
    cacheKeyForAsset(storageKey),
    () => fileStorage.getSignedUrl(storageKey, SIGNED_URL_TTL_SECONDS),
    CACHE_TTL_SECONDS
  );
};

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
    this._assertValidAssetType(type);

    // Limit: max 10 per tipe
    const count = await this._assertAssetQuota(userId, type);

    // Decode base64 → buffer
    const { ext, mimeSubtype, originalBuffer } = this._decodeSignatureAssetImage(image);

    // [PERF] Validasi ukuran + compress (raster) sebelum upload.
    const { buffer, uploadMime } = await this._prepareSignatureAssetBuffer(originalBuffer, mimeSubtype, type, userId);

    const { storageKey } = this._buildSignatureAssetStorageKey(userId, type, buffer, uploadMime, ext);

    // Jika response upload sebelumnya hilang, retry akan menemukan row DB
    // berdasarkan storageKey deterministic dan return existing asset.
    const shouldBeDefault = isDefault !== false || count === 0;
    const existingAsset = await this.repo.findByStorageKey?.(userId, storageKey);
    const reused = await this._returnExistingAssetIfReusable(existingAsset, shouldBeDefault, userId, type);
    if (reused) return reused;

    await this.fileStorage.uploadFile(storageKey, buffer, uploadMime);
    try {
      // Generate signed URL (long expiry: 7 days)
      const imageUrl = await this.fileStorage.getSignedUrl(storageKey, 7 * 24 * 60 * 60);

      // Simpan ke DB. Default switching dibungkus transaction agar tidak ada
      // state "semua default false" bila create gagal setelah unset.
      const asset = await this.repo.createWithDefault({
        userId,
        type,
        imageUrl,
        storageKey,
        label: label || null,
        isDefault: shouldBeDefault,
        metadata: metadata || undefined,
      }, shouldBeDefault);

      return asset;
    } catch (err) {
      await this.fileStorage.deleteFile(storageKey).catch((cleanupErr) => {
        console.warn(`[signatureAsset] Gagal cleanup orphan storage ${storageKey}: ${cleanupErr.message}`);
      });
      throw err;
    }
  }

  /** @private Validasi tipe asset. */
  _assertValidAssetType(type) {
    if (!VALID_SIGNATURE_ASSET_TYPES.includes(type)) {
      throw CommonError.BadRequest(`Tipe asset tidak valid: ${type}`);
    }
  }

  /** @private Cek kuota maksimal asset per tipe. @returns {Promise<number>} count saat ini. */
  async _assertAssetQuota(userId, type) {
    const count = await this.repo.countByUserAndType(userId, type);
    if (count >= MAX_ASSET_PER_TYPE) {
      throw CommonError.BadRequest(`Batas maksimal ${MAX_ASSET_PER_TYPE} asset per tipe tercapai.`);
    }
    return count;
  }

  /**
   * @private
   * Validasi + decode base64 data URI image.
   * @returns {{ext: string, mimeSubtype: string, originalBuffer: Buffer}}
   */
  _decodeSignatureAssetImage(image) {
    if (!image || !image.startsWith('data:image/')) {
      throw CommonError.BadRequest('Format gambar tidak valid. Harus berupa base64 data URL.');
    }

    const matches = image.match(/^data:image\/(png|jpeg|jpg|svg\+xml);base64,(.+)$/);
    if (!matches) {
      throw CommonError.BadRequest('Format base64 tidak valid.');
    }

    const mimeSubtype = matches[1];
    const ext = mimeSubtype === 'jpeg' ? 'jpg' : mimeSubtype.replace('+xml', '');
    const originalBuffer = Buffer.from(matches[2], 'base64');
    return { ext, mimeSubtype, originalBuffer };
  }

  /**
   * @private
   * Validasi ukuran lalu compress (kecuali SVG). Return buffer + mime final.
   * @returns {Promise<{buffer: Buffer, uploadMime: string}>}
   */
  async _prepareSignatureAssetBuffer(originalBuffer, mimeSubtype, type, userId) {
    // Validasi ukuran (max 2MB) — cek sebelum compress supaya user yang
    // upload image gigantis (mis. screenshot 5MB) langsung di-tolak tanpa
    // sia-sia waktu CPU compress.
    if (originalBuffer.length > MAX_ASSET_INPUT_BYTES) {
      throw CommonError.BadRequest('Ukuran gambar melebihi 2MB.');
    }

    // [PERF] Compress image sebelum upload ke Backblaze.
    //
    // SVG di-skip karena sharp tidak optimal untuk vector image — biarkan
    // raw upload. Format raster (PNG/JPEG) di-pipeline melalui sharp:
    //   - Trim transparent edges (signature canvas biasanya banyak whitespace)
    //   - Resize max 800x400 (cukup untuk display PDF page)
    //   - Re-encode PNG palette compression level 9
    //
    // Hasil: typical signature canvas ~30-100KB → 5-15KB (-70-90%).
    // Audit trail PDF generation jadi lebih cepat (image lebih kecil =
    // base64 lebih pendek = pdf-lib parse lebih cepat).
    if (mimeSubtype === 'svg+xml') {
      return { buffer: originalBuffer, uploadMime: `image/${mimeSubtype}` };
    }

    const compressed = await compressSignatureAsset(originalBuffer, {
      trim: true,
      maxWidth: 800,
      maxHeight: 400,
    });

    // Log saving untuk monitoring (opsional — bisa pakai logger.info nanti).
    const savedKB = (compressed.originalSize - compressed.compressedSize) / 1024;
    if (savedKB > 5) {
      console.log(
        `[signatureAsset] Compressed ${type} for user ${userId}: ` +
        `${(compressed.originalSize / 1024).toFixed(1)}KB → ${(compressed.compressedSize / 1024).toFixed(1)}KB ` +
        `(saved ${savedKB.toFixed(1)}KB)`
      );
    }

    return { buffer: compressed.buffer, uploadMime: compressed.mimeType };
  }

  /**
   * @private
   * Bangun deterministic storage key dari hash konten.
   * @returns {{storageKey: string, contentHash: string}}
   */
  _buildSignatureAssetStorageKey(userId, type, buffer, uploadMime, ext) {
    const uploadExt = uploadMime.includes('jpeg') ? 'jpg' : uploadMime.includes('png') ? 'png' : ext;
    const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');
    // Deterministic key: retry payload yang sama tidak membuat file storage baru.
    const uniqueName = `${type}_${contentHash.slice(0, 24)}.${uploadExt}`;
    const storageKey = `signatures/${userId}/${uniqueName}`;
    return { storageKey, contentHash };
  }

  /**
   * @private
   * Idempotent retry: kalau row dengan storageKey deterministic sudah ada,
   * return existing asset (set default bila perlu).
   * @returns {Promise<object|null>}
   */
  async _returnExistingAssetIfReusable(existingAsset, shouldBeDefault, userId, type) {
    if (!existingAsset) return null;
    if (shouldBeDefault && !existingAsset.isDefault) {
      return this.repo.setDefault(existingAsset.id, userId, type);
    }
    return existingAsset;
  }

  /**
   * List semua assets milik user.
   *
   * [H-7] Pakai cache signed URL (TTL 24 jam) — sebelumnya regenerate untuk
   * semua asset setiap request. Kalau cache hit → langsung pakai. Kalau miss
   * (belum pernah / expired) → generate baru dan masukkan cache.
   */
  async getAssets(userId, type = null) {
    const assets = await this.repo.findByUser(userId, type);

    const refreshed = await Promise.all(assets.map(async (asset) => {
      try {
        const freshUrl = await getCachedSignedUrl(this.fileStorage, asset.storageKey);
        return { ...asset, imageUrl: freshUrl };
      } catch {
        return asset; // Fallback ke URL lama bila gagal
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

    // [H-7][Redis P1-2] Invalidate cache entry — file sudah hilang,
    // jangan return URL stale.
    await invalidate(cacheKeyForAsset(asset.storageKey));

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
