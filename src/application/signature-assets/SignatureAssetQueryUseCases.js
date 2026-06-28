import { cacheAside } from '../../lib/cache.js';

const SIGNED_URL_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 hari (sama dengan upload)
const CACHE_TTL_SECONDS = 24 * 60 * 60; // 24 jam

const cacheKeyForAsset = (storageKey) => `signurl:asset:${storageKey}`;

const getCachedSignedUrl = async (fileStorage, storageKey) => {
  return cacheAside(
    cacheKeyForAsset(storageKey),
    () => fileStorage.getSignedUrl(storageKey, SIGNED_URL_TTL_SECONDS),
    CACHE_TTL_SECONDS
  );
};

export class SignatureAssetQueryUseCases {
  constructor(signatureAssetRepository, fileStorage) {
    this.repo = signatureAssetRepository;
    this.fileStorage = fileStorage;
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
}
