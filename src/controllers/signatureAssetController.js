import asyncHandler from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/responseHelper.js';
import CommonError from '../errors/CommonError.js';

/**
 * @function createSignatureAssetController
 * @description Factory untuk controller SignatureAsset.
 * @param {import('../application/signature-assets/SignatureAssetUseCases.js').SignatureAssetUseCases} signatureAssetUseCases
 */
export function createSignatureAssetController(signatureAssetUseCases) {
  return {
    /**
     * POST /api/signatures/assets
     * Upload asset baru (TTD/Paraf/Stamp/Text/Date).
     */
    upload: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw CommonError.Unauthorized('User tidak terautentikasi.');

      const { image, type, label, isDefault, metadata } = req.body;
      if (!image || !type) {
        throw CommonError.BadRequest('Field "image" dan "type" wajib diisi.');
      }

      let parsedMetadata = null;
      if (metadata !== undefined && metadata !== null && metadata !== '') {
        if (typeof metadata === 'string') {
          try {
            parsedMetadata = JSON.parse(metadata);
          } catch {
            throw CommonError.BadRequest('Format metadata JSON tidak valid.');
          }
        } else if (typeof metadata === 'object') {
          parsedMetadata = metadata;
        } else {
          throw CommonError.BadRequest('Format metadata harus berupa objek JSON.');
        }
      }

      const asset = await signatureAssetUseCases.uploadAsset(userId, {
        image,
        type,
        label,
        isDefault,
        metadata: parsedMetadata,
      });

      return sendSuccess(res, 'Asset berhasil disimpan.', asset, 201);
    }),

    /**
     * GET /api/signatures/assets
     * List semua assets milik user (optional filter by type).
     */
    list: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw CommonError.Unauthorized('User tidak terautentikasi.');

      const { type } = req.query;
      const assets = await signatureAssetUseCases.getAssets(userId, type || null);

      return sendSuccess(res, 'Berhasil mengambil assets.', assets);
    }),

    /**
     * DELETE /api/signatures/assets/:id
     * Hapus asset.
     */
    delete: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw CommonError.Unauthorized('User tidak terautentikasi.');

      const { id } = req.params;
      const result = await signatureAssetUseCases.deleteAsset(userId, id);

      return sendSuccess(res, result.message);
    }),

    /**
     * PATCH /api/signatures/assets/:id/default
     * Set asset sebagai default.
     */
    setDefault: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw CommonError.Unauthorized('User tidak terautentikasi.');

      const { id } = req.params;
      const asset = await signatureAssetUseCases.setDefault(userId, id);

      return sendSuccess(res, 'Asset berhasil di-set sebagai default.', asset);
    }),
  };
}
