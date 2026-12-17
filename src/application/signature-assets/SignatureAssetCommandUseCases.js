import crypto from 'node:crypto';
import CommonError from '../../errors/CommonError.js';
import { invalidate } from '../../lib/cache.js';
import { compressSignatureAsset } from '../../infrastructure/image/imageCompressor.js';
import { checkMagicBytes } from '../../utils/fileSignature.js';
import logger from '../../utils/logger.js';

const VALID_SIGNATURE_ASSET_TYPES = Object.freeze(['signature', 'initial', 'stamp', 'text', 'date']);
const MAX_ASSET_PER_TYPE = 10;
const MAX_ASSET_INPUT_BYTES = 2 * 1024 * 1024; // 2MB

const UNSAFE_SVG_PATTERNS = [
  /<script\b/i,
  /\bon[a-z]+\s*=/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /data\s*:\s*text\/html/i,
  /<foreignObject\b/i,
  /<iframe\b/i,
  /<embed\b/i,
  /<object\b/i,
  /<!ENTITY\b/i,
  /(?:href|xlink:href)\s*=\s*["']\s*https?:/i,
];

function assertSafeSvgBuffer(buffer) {
  const svgText = buffer.toString('utf8');
  if (!/<svg\b/i.test(svgText)) {
    throw CommonError.BadRequest('File SVG tidak valid (elemen <svg> tidak ditemukan).');
  }
  for (const pattern of UNSAFE_SVG_PATTERNS) {
    if (pattern.test(svgText)) {
      throw CommonError.BadRequest('Konten SVG mengandung elemen/skrip berbahaya dan ditolak.');
    }
  }
}

export class SignatureAssetCommandUseCases {
  constructor(signatureAssetRepository, fileStorage) {
    this.repo = signatureAssetRepository;
    this.fileStorage = fileStorage;
  }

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

      // Simpan ke DB dengan batas kuota atomik di dalam transaksi.
      const asset = await this.repo.createWithDefault(
        {
          userId,
          type,
          imageUrl,
          storageKey,
          label: label || null,
          isDefault: shouldBeDefault,
          metadata: metadata || undefined,
        },
        shouldBeDefault,
        MAX_ASSET_PER_TYPE
      );

      return asset;
    } catch (err) {
      await this.fileStorage.deleteFile(storageKey).catch((cleanupErr) => {
        logger.warn(`[signatureAsset] Gagal cleanup orphan storage ${storageKey}: ${cleanupErr.message}`);
      });
      throw err;
    }
  }

  async deleteAsset(userId, assetId) {
    const asset = await this.repo.findById(assetId);
    if (!asset) throw CommonError.NotFound('Asset tidak ditemukan.');
    if (asset.userId !== userId) throw CommonError.Forbidden('Anda tidak memiliki akses ke asset ini.');

    // Hapus baris DB terlebih dahulu agar tidak meninggalkan row DB yang menunjuk ke objek hilang.
    await this.repo.delete(assetId);

    // Best-effort cleanup storage + cache invalidation setelah DB berhasil terhapus.
    try {
      await this.fileStorage.deleteFile(asset.storageKey);
    } catch (err) {
      logger.warn(`[SignatureAssetService] Gagal hapus file dari storage: ${err.message}`);
    }

    await invalidate(`signurl:asset:${asset.storageKey}`);

    return { message: 'Asset berhasil dihapus.' };
  }

  async setDefault(userId, assetId) {
    const asset = await this.repo.findById(assetId);
    if (!asset) throw CommonError.NotFound('Asset tidak ditemukan.');
    if (asset.userId !== userId) throw CommonError.Forbidden('Anda tidak memiliki akses ke asset ini.');

    const updated = await this.repo.setDefault(assetId, userId, asset.type);
    return updated;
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
    const base64Body = matches[2];
    const estimatedBytes = Math.ceil((base64Body.length * 3) / 4);
    if (estimatedBytes > MAX_ASSET_INPUT_BYTES + 16) {
      throw CommonError.BadRequest('Ukuran gambar melebihi 2MB.');
    }

    const ext = mimeSubtype === 'jpeg' ? 'jpg' : mimeSubtype.replace('+xml', '');
    const originalBuffer = Buffer.from(base64Body, 'base64');
    return { ext, mimeSubtype, originalBuffer };
  }

  /**
   * @private
   * Validasi ukuran, magic bytes, dan keamanan SVG sebelum compress.
   * @returns {Promise<{buffer: Buffer, uploadMime: string}>}
   */
  async _prepareSignatureAssetBuffer(originalBuffer, mimeSubtype, type, userId) {
    if (!originalBuffer || originalBuffer.length === 0) {
      throw CommonError.BadRequest('Gambar asset tidak boleh kosong.');
    }
    if (originalBuffer.length > MAX_ASSET_INPUT_BYTES) {
      throw CommonError.BadRequest('Ukuran gambar melebihi 2MB.');
    }

    if (mimeSubtype === 'svg+xml') {
      assertSafeSvgBuffer(originalBuffer);
      return { buffer: originalBuffer, uploadMime: `image/${mimeSubtype}` };
    }

    if (!checkMagicBytes(originalBuffer, `image/${mimeSubtype}`)) {
      throw CommonError.BadRequest('Isi file gambar tidak cocok dengan tipe MIME (PNG/JPEG invalid).');
    }

    const compressed = await compressSignatureAsset(originalBuffer, {
      trim: true,
      maxWidth: 800,
      maxHeight: 400,
    });

    const savedKB = (compressed.originalSize - compressed.compressedSize) / 1024;
    if (savedKB > 5) {
      logger.info(
        `[signatureAsset] Compressed ${type} for user ${userId}: ` +
        `${(compressed.originalSize / 1024).toFixed(1)}KB -> ${(compressed.compressedSize / 1024).toFixed(1)}KB ` +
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
}
