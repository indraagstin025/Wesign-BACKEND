import { Router } from 'express';
import { body, param, query } from 'express-validator';
import authMiddleware from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validate.js';
import { signatureAssetUploadRateLimiter } from '../middleware/rateLimitMiddleware.js';

const VALID_TYPES = ['signature', 'initial', 'stamp', 'text', 'date'];

/**
 * @function signatureAssetRoutes
 * @description Routes untuk CRUD Signature Assets.
 */
export function signatureAssetRoutes(signatureAssetController) {
  const router = Router();

  const validateAssetId = [
    param('id')
      .isUUID()
      .withMessage("Parameter 'id' asset harus berupa UUID valid."),
    validate,
  ];

  const validateUploadBody = [
    body('type')
      .isIn(VALID_TYPES)
      .withMessage(`Tipe asset harus salah satu dari: ${VALID_TYPES.join(', ')}.`),
    body('image')
      .isString()
      .notEmpty()
      .withMessage('Field "image" wajib diisi.'),
    body('label')
      .optional({ values: 'null' })
      .isString()
      .trim()
      .isLength({ max: 100 })
      .withMessage('Label maksimal 100 karakter.'),
    body('isDefault')
      .optional()
      .isBoolean()
      .withMessage('isDefault harus berupa boolean.'),
    validate,
  ];

  const validateListQuery = [
    query('type')
      .optional()
      .isIn(VALID_TYPES)
      .withMessage(`Filter tipe asset harus salah satu dari: ${VALID_TYPES.join(', ')}.`),
    validate,
  ];

  // POST /api/signatures/assets — Upload asset baru
  router.post(
    '/',
    authMiddleware,
    signatureAssetUploadRateLimiter,
    validateUploadBody,
    signatureAssetController.upload
  );

  // GET /api/signatures/assets — List assets user
  router.get('/', authMiddleware, validateListQuery, signatureAssetController.list);

  // DELETE /api/signatures/assets/:id — Hapus asset
  router.delete('/:id', authMiddleware, validateAssetId, signatureAssetController.delete);

  // PATCH /api/signatures/assets/:id/default — Set default
  router.patch('/:id/default', authMiddleware, validateAssetId, signatureAssetController.setDefault);

  return router;
}
