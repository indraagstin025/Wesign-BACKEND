import { Router } from 'express';
import authMiddleware from '../middleware/authMiddleware.js';

/**
 * @function signatureAssetRoutes
 * @description Routes untuk CRUD Signature Assets.
 */
export function signatureAssetRoutes(signatureAssetController) {
  const router = Router();

  // POST /api/signatures/assets — Upload asset baru
  router.post('/', authMiddleware, signatureAssetController.upload);

  // GET /api/signatures/assets — List assets user
  router.get('/', authMiddleware, signatureAssetController.list);

  // DELETE /api/signatures/assets/:id — Hapus asset
  router.delete('/:id', authMiddleware, signatureAssetController.delete);

  // PATCH /api/signatures/assets/:id/default — Set default
  router.patch('/:id/default', authMiddleware, signatureAssetController.setDefault);

  return router;
}
