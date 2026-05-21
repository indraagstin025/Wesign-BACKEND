import asyncHandler from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/responseHelper.js';
import CommonError from '../errors/CommonError.js';

/**
 * @function createSignatureAssetController
 * @description Factory untuk controller SignatureAsset.
 */
export function createSignatureAssetController(signatureAssetService) {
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

      const asset = await signatureAssetService.uploadAsset(userId, {
        image,
        type,
        label,
        isDefault,
        metadata: metadata ? (typeof metadata === 'string' ? JSON.parse(metadata) : metadata) : null,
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
      const assets = await signatureAssetService.getAssets(userId, type || null);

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
      const result = await signatureAssetService.deleteAsset(userId, id);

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
      const asset = await signatureAssetService.setDefault(userId, id);

      return sendSuccess(res, 'Asset berhasil di-set sebagai default.', asset);
    }),
  };
}
