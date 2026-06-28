import { SignatureAssetCommandUseCases } from './SignatureAssetCommandUseCases.js';
import { SignatureAssetQueryUseCases } from './SignatureAssetQueryUseCases.js';

export class SignatureAssetUseCases {
  constructor(signatureAssetRepository, fileStorage) {
    this.commands = new SignatureAssetCommandUseCases(signatureAssetRepository, fileStorage);
    this.queries = new SignatureAssetQueryUseCases(signatureAssetRepository, fileStorage);
  }

  // --- Commands ---
  async uploadAsset(userId, data) {
    return this.commands.uploadAsset(userId, data);
  }

  async deleteAsset(userId, assetId) {
    return this.commands.deleteAsset(userId, assetId);
  }

  async setDefault(userId, assetId) {
    return this.commands.setDefault(userId, assetId);
  }

  // --- Queries ---
  async getAssets(userId, type = null) {
    return this.queries.getAssets(userId, type);
  }
}
