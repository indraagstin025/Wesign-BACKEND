import asyncHandler from "../utils/asyncHandler.js";
import CommonError from "../errors/CommonError.js";
import { sendSuccess } from "../utils/responseHelper.js";
import {
  getIdempotencyKey,
  hashBuffer,
  hashIdempotencyPayload,
  runIdempotentRequest,
  withReplayMarker,
} from "../lib/idempotency.js";

import { getRealIpAddress } from "../utils/requestHelper.js";
import { assertUuid } from "../utils/validationUtils.js";

const MAX_PACKAGE_PAGE_LIMIT = 50;

const parsePositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * Membuat instance PackageController dengan dependency injection.
 * @param {import('../application/packages/PackageUseCases.js').PackageUseCases} packageService - Instance logika bisnis untuk paket dokumen.
 * @returns {object} Kumpulan method controller untuk manajemen paket tanda tangan.
 */
export const createPackageController = (packageService) => {
  if (!packageService) {
    throw new Error("createPackageController: 'packageService' tidak disediakan.");
  }

  return {
    /**
     * @description Membuat paket baru (envelope) yang berisi beberapa dokumen untuk ditandatangani sekaligus.
     * @route   POST /api/packages
     *
     * [BUG-24 FIX] Sebelumnya tidak ada idempotency — retry akibat network
     * glitch bisa membuat package duplikat merujuk dokumen yang sama.
     */
    createPackage: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { documentIds, title, label } = req.body;

      if (!documentIds || !Array.isArray(documentIds) || documentIds.length === 0) {
        throw CommonError.BadRequest("Array 'documentIds' (berisi ID dokumen) wajib diisi.");
      }

      const idempotencyKey = getIdempotencyKey(req);
      const fingerprint = hashIdempotencyPayload({
        userId,
        // Sort supaya urutan documentIds tidak mempengaruhi fingerprint.
        // Client yang retry dengan urutan berbeda tetap dianggap sama.
        documentIds: [...documentIds].map(String).sort((a, b) => a.localeCompare(b)),
        title: title || null,
        label: label || null,
      });

      const { data: newPackage, replayed } = await runIdempotentRequest({
        key: idempotencyKey,
        scope: `packages:create:${userId}`,
        fingerprint,
        handler: () => packageService.createPackage(userId, title, documentIds, label),
      });

      return sendSuccess(
        res,
        replayed ? "Paket sudah dibuat sebelumnya." : "Paket berhasil dibuat.",
        withReplayMarker(newPackage, replayed),
        replayed ? 200 : 201,
      );
    }),

    /**
     * @description Mengupload banyak file PDF sekaligus untuk membuat Paket baru.
     *   Mendukung partial success: file yang valid tetap tersimpan, file yang
     *   gagal validasi dilaporkan per-file.
     * @route   POST /api/packages/upload
     */
    uploadPackage: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { title, label } = req.body;
      const files = req.files;

      if (!files || files.length === 0) {
        throw CommonError.BadRequest("Tidak ada file yang diunggah.");
      }

      const idempotencyKey = getIdempotencyKey(req);
      const fingerprint = hashIdempotencyPayload({
        userId,
        title: title || null,
        label: label || null,
        files: files.map((file, index) => ({
          index,
          name: file.originalname,
          size: file.size,
          mimeType: file.mimetype,
          hash: hashBuffer(file.buffer),
        })),
      });

      const { data: result, replayed } = await runIdempotentRequest({
        key: idempotencyKey,
        scope: `packages:upload:${userId}`,
        fingerprint,
        handler: () => packageService.createPackageMultiUpload(userId, title, label, files),
      });

      if (result.status === "partial_success") {
        return sendSuccess(
          res,
          replayed
            ? "Hasil upload paket sebelumnya dikembalikan."
            : `${result.summary.success} dari ${result.summary.total} dokumen berhasil diunggah. ${result.summary.failed} file gagal.`,
          withReplayMarker(result, replayed),
          207,
          null,
          "partial_success",
        );
      }

      return sendSuccess(
        res,
        replayed
          ? "Paket sudah diproses sebelumnya."
          : `${result.summary.total} dokumen berhasil diunggah dalam paket baru.`,
        withReplayMarker(result, replayed),
        replayed ? 200 : 201
      );
    }),

    /**
     * @description Mendapatkan batch presigned upload URLs untuk upload langsung (HTTP PUT) dokumen paket ke Backblaze B2.
     * @route   POST /api/packages/presigned-urls
     */
    getBatchPresignedUrls: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { files } = req.body;

      if (!files || !Array.isArray(files) || files.length === 0) {
        throw CommonError.BadRequest("Array 'files' berisi nama dokumen wajib disediakan.");
      }

      const result = await packageService.getBatchPresignedUrls(userId, files);
      return sendSuccess(res, "Batch presigned upload URLs berhasil dibuat.", result, 200);
    }),

    /**
     * @description Konfirmasi direct upload untuk batch paket dokumen setelah selesai di-PUT ke Backblaze B2.
     * @route   POST /api/packages/confirm-upload
     *
     * [BUG-23 FIX] Sebelumnya tidak ada idempotency — retry akibat network
     * glitch bisa membuat package + document DUPLIKAT merujuk file B2 yang
     * sama. Setiap dokumen akan tercatat 2× di DB meskipun file fisiknya
     * hanya 1. Konsisten dengan pola `/upload` yang sudah pakai
     * `runIdempotentRequest`.
     */
    confirmPackageUpload: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { title, label, documents } = req.body;

      if (!documents || !Array.isArray(documents) || documents.length === 0) {
        throw CommonError.BadRequest("Array 'documents' berisi dokumen yang terunggah wajib disediakan.");
      }

      const idempotencyKey = getIdempotencyKey(req);
      const fingerprint = hashIdempotencyPayload({
        userId,
        title: title || null,
        label: label || null,
        documents: documents.map((doc, index) => ({
          index,
          fileName: doc.fileName || null,
          filePath: doc.filePath || null,
          hash: doc.hash || null,
        })),
      });

      const { data: result, replayed } = await runIdempotentRequest({
        key: idempotencyKey,
        scope: `packages:confirm-upload:${userId}`,
        fingerprint,
        handler: () => packageService.confirmPackageDirectUpload(userId, { title, label, documents }),
      });

      if (result.status === "partial_success") {
        return sendSuccess(
          res,
          replayed
            ? "Hasil konfirmasi upload paket sebelumnya dikembalikan."
            : `${result.summary.success} dari ${result.summary.total} dokumen berhasil diverifikasi. ${result.summary.failed} file gagal.`,
          withReplayMarker(result, replayed),
          207,
          null,
          "partial_success",
        );
      }

      return sendSuccess(
        res,
        replayed
          ? "Paket sudah diproses sebelumnya."
          : `${result.summary.total} dokumen berhasil diverifikasi dan disimpan dalam paket baru.`,
        withReplayMarker(result, replayed),
        replayed ? 200 : 201,
      );
    }),

    /**
     * @description Mengambil detail lengkap sebuah paket.
     * @route   GET /api/packages/:packageId
     */
    getPackageDetails: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { packageId } = req.params;

      const packageDetails = await packageService.getPackageDetails(packageId, userId);
      return sendSuccess(res, "Detail paket berhasil diambil.", packageDetails);
    }),

    /**
     * @description Get a list of all packages for the logged-in user with pagination.
     * @route   GET /api/packages?page=1&limit=5&status=&search=
     */
    getAllPackages: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const page = parsePositiveInt(req.query.page, 1);
      const limit = Math.min(parsePositiveInt(req.query.limit, 5), MAX_PACKAGE_PAGE_LIMIT);
      // deepcode ignore TypeConfusion: safe string type validation applied
      const status = typeof req.query?.status === "string" ? req.query.status : null;
      // deepcode ignore TypeConfusion: safe string type validation applied
      const search = typeof req.query?.search === "string" ? req.query.search : null;

      const result = await packageService.getAllPackages(userId, { page, limit, status, search });
      return sendSuccess(res, "Daftar paket berhasil diambil.", result);
    }),

    /**
     * @description Memproses tanda tangan untuk semua dokumen di dalam paket sekaligus.
     * @route   POST /api/packages/:packageId/sign
     */
    signPackage: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { packageId } = req.params;
      const { signatures, auditTrailMode } = req.body;

      if (!signatures || !Array.isArray(signatures) || signatures.length === 0) {
        throw CommonError.BadRequest("Array 'signatures' (berisi data TTD) wajib diisi.");
      }

      const userIpAddress = getRealIpAddress(req);
      const result = await packageService.signPackage(
        packageId,
        userId,
        signatures,
        userIpAddress,
        req,
        auditTrailMode || "embedded",
        { idempotencyKey: getIdempotencyKey(req) },
      );

      // Phase 4: kalau service return job mode, status 202 Accepted.
      if (result?.mode === "job") {
        return res.status(202).json({
          status: "success",
          message: "Permintaan tanda tangan paket diterima dan sedang diproses.",
          data: {
            jobId: result.jobId,
            status: result.status,
            reused: !!result.reused,
            mode: "job",
          },
        });
      }

      return sendSuccess(res, "Paket berhasil ditandatangani.", result);
    }),

    /**
     * @description Unduh seluruh dokumen paket (completed) sebagai ZIP (streaming).
     * @route   GET /api/packages/:packageId/download-zip
     */
    downloadPackageZip: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { packageId } = req.params;
      assertUuid(packageId, "packageId");

      const { zipName, entries } = await packageService.prepareArchive(packageId, userId);

      res.status(200);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${encodeURIComponent(zipName)}"; filename*=UTF-8''${encodeURIComponent(zipName)}`,
      );
      res.setHeader("Cache-Control", "no-store");

      await packageService.streamArchive(entries, res);
    }),

    /**
     * @description Update Paket (title, label)
     * @route   PUT /api/packages/:packageId
     */
    updatePackage: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { packageId } = req.params;
      const { title, label } = req.body;

      const updatedPackage = await packageService.updatePackage(packageId, userId, { title, label });
      return sendSuccess(res, "Paket berhasil diperbarui.", updatedPackage);
    }),

    /**
     * @description Hapus Paket
     * @route   DELETE /api/packages/:packageId
     */
    deletePackage: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { packageId } = req.params;

      await packageService.deletePackage(packageId, userId);
      return sendSuccess(res, "Paket berhasil dihapus.");
    }),

    // ── Trash (Soft Delete) — User Self-Service ───────────────────────────

    /**
     * @description Mengambil paket milik user yang sudah di-soft-delete.
     * @route GET /api/packages/trash
     */
    getMyTrash: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const page = parsePositiveInt(req.query.page, 1);
      const limit = Math.min(parsePositiveInt(req.query.limit, 10), MAX_PACKAGE_PAGE_LIMIT);

      const result = await packageService.getMyDeletedPackages(userId, { page, limit });
      return sendSuccess(res, "Daftar paket terhapus berhasil diambil.", result);
    }),

    /**
     * @description Restore paket milik user dari trash.
     * @route POST /api/packages/trash/:packageId/restore
     */
    restoreMyPackage: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { packageId } = req.params;

      const restored = await packageService.restoreMyPackage(packageId, userId);
      return sendSuccess(res, "Paket berhasil di-restore.", restored);
    }),

    /**
     * @description Hard delete paket milik user dari trash.
     * @route DELETE /api/packages/trash/:packageId
     */
    hardDeleteMyPackage: asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      const { packageId } = req.params;

      await packageService.hardDeletePackage(packageId, userId);
      return sendSuccess(res, "Paket berhasil dihapus secara permanen.");
    }),
  };
};
