import { SignatureAssetUseCases } from '../application/signature-assets/SignatureAssetUseCases.js';

/**
 * @class SignatureAssetService
 * @description Proxy layer untuk SignatureAssetUseCases agar backward compatible
 *              dengan controller dan service lama.
 */
export class SignatureAssetService {
  constructor(signatureAssetRepository, fileStorage) {
    this.useCases = new SignatureAssetUseCases(signatureAssetRepository, fileStorage);
  }

  async uploadAsset(userId, data) {
    return this.useCases.uploadAsset(userId, data);
  }

  async getAssets(userId, type = null) {
    return this.useCases.getAssets(userId, type);
  }

  async deleteAsset(userId, assetId) {
    return this.useCases.deleteAsset(userId, assetId);
  }

  async setDefault(userId, assetId) {
    return this.useCases.setDefault(userId, assetId);
  }
}

export default SignatureAssetService;
