import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import crypto from "node:crypto";

import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { DocumentAccessGuard } from "../../domain/DocumentAccessGuard.js";
import { FileUploadPipeline } from "../../infrastructure/upload/FileUploadPipeline.js";
import { StorageCleaner } from "../../infrastructure/storage/StorageCleaner.js";
import { Hasher } from "../../infrastructure/hashing/Hasher.js";
import { buildVerificationUrl } from "../../utils/urlHelper.js";
import { AuditTrailUploader } from "../../infrastructure/pdf/AuditTrailUploader.js";
import { cacheAside, invalidatePattern } from "../../lib/cache.js";
import { metrics } from "../../lib/networkReliabilityMetrics.js";
import { logMemoryUsage } from "../../utils/memoryLogger.js";
import { isSigningJobEnabled } from "../../config/signingJobConfig.js";

/**
 * [Redis P2-2] Cache key + TTL untuk paginated package list.
 *
 * Pattern: `pkgs:list:{userId}:p{page}:l{limit}:f{filterHash}`
 * - filterHash = MD5 8 char dari `JSON.stringify({ status, search })`
 * - TTL 60 detik. Mutation (create/update/delete/sign/restore) invalidate
 *   seluruh `pkgs:list:{userId}:*`.
 */
const PKGS_LIST_CACHE_TTL_SECONDS = 60;

const _hashPkgFilters = (filters) =>
  crypto
    .createHash("md5")
    .update(JSON.stringify(filters))
    .digest("hex")
    .slice(0, 8);

const _pkgsListCacheKey = (userId, page, limit, filters) =>
  `pkgs:list:${userId}:p${page}:l${limit}:f${_hashPkgFilters(filters)}`;

const _pkgsListInvalidationPattern = (userId) => `pkgs:list:${userId}:*`;

const DEFAULT_UPLOAD_CONCURRENCY = 4;

const resolveUploadConcurrency = (value = process.env.UPLOAD_CONCURRENCY) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_UPLOAD_CONCURRENCY;
  return parsed;
};

const allSettledWithConcurrency = async (items, concurrency, mapper) => {
  const results = new Array(items.length);
  let nextIndex = 0;

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        try {
          results[currentIndex] = {
            status: "fulfilled",
            value: await mapper(items[currentIndex], currentIndex),
          };
        } catch (reason) {
          results[currentIndex] = { status: "rejected", reason };
        }
      }
    }
  );

  await Promise.all(workers);
  return results;
};

/**
 * @file packageService.js
 * @description Service untuk manajemen paket dokumen (Bulk Signing).
 * Menggunakan komponen upload, cleanup, akses, dan hashing lewat composition.
 */
export class PackageUseCases {
  /**
   * @param {Object} packageRepository
   * @param {Object} documentRepository
   * @param {Object} versionRepository
   * @param {Object} pdfService
   * @param {Object} auditService
   * @param {Object} userService
   * @param {Object} fileStorage
   */
  constructor({
    packageRepository,
    documentRepository,
    versionRepository,
    pdfService,
    auditService,
    userService,
    fileStorage,
    uploadPipeline = null,
    storageCleaner = null,
    accessGuard = null,
    hasher = null,
    uploadConcurrency = null,
    signingJobService = null,
  } = {}) {
    if (!packageRepository || !documentRepository || !versionRepository || !pdfService || !auditService) {
      throw CommonError.InternalServerError("PackageService: Semua Repository dan Service pendukung wajib diberikan.");
    }

    this.packageRepository = packageRepository;
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.pdfService = pdfService;
    this.auditService = auditService;
    this.userService = userService;
    this.fileStorage = fileStorage;
    this.uploadPipeline = uploadPipeline || new FileUploadPipeline({ fileStorage });
    this.storageCleaner = storageCleaner || new StorageCleaner({ fileStorage });
    this.accessGuard = accessGuard || new DocumentAccessGuard();
    this.hasher = hasher || new Hasher();
    this.uploadConcurrency = resolveUploadConcurrency(uploadConcurrency);
    this.signingJobService = signingJobService;
  }

  async _processDocumentUpload(userId, file) {
    return this.uploadPipeline.upload(userId, file);
  }

  async _safeDeleteUploadedFile(filePath) {
    return this.storageCleaner.safeDelete(filePath);
  }

  _validatePackageUploadFiles(files) {
    const limit = DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS;
    if (files.length > limit) {
      throw CommonError.BadRequest(`Terlalu banyak dokumen dalam satu paket. Maksimal ${limit} file.`);
    }

    const seenHashes = new Map();
    for (const file of files) {
      if (!file?.buffer || file.size === 0) {
        throw CommonError.BadRequest("Salah satu file dokumen tidak valid atau kosong.");
      }

      const hash = this.hasher.sha256Hex(file.buffer);
      const firstFileName = seenHashes.get(hash);
      if (firstFileName) {
        throw CommonError.BadRequest(
          `File duplikat dalam paket: "${file.originalname}" memiliki konten yang sama dengan "${firstFileName}".`
        );
      }
      seenHashes.set(hash, file.originalname);
    }
  }

  async _cleanupUploadedPackageFiles(uploadedPaths) {
    for (const path of uploadedPaths) {
      await this._safeDeleteUploadedFile(path);
    }
  }

  async _cleanupPackageUploadDocuments(uploaded) {
    for (const item of uploaded) {
      try {
        await this.documentRepository.update(item.documentId, { currentVersionId: null });
        await this.documentRepository.deleteById(item.documentId);
      } catch (cleanupErr) {
        console.warn(`[PackageService] cleanup orphan doc gagal (${item.documentId}):`, cleanupErr.message);
      }
    }
  }

  async _verifyAccess(document, userId, errorMessage) {
    return this.accessGuard.verifyAccess(document, userId, errorMessage);
  }

  /**
   * Membuat paket dari dokumen-dokumen yang sudah ada di sistem.
   *
   * [CR-1] Sebelumnya: `createPackageWithDocuments(userId, title, docVersionIds)` —
   *   3 argumen, padahal repo butuh 4 (`label` di posisi 3). Akibatnya
   *   `docVersionIds` masuk ke posisi `label` dan parameter `docVersionIds`
   *   di repo `undefined` → `TypeError: Cannot read properties of undefined`
   *   saat `.map()`. Endpoint `POST /api/packages` selalu gagal 500.
   *
   *   Sekarang: terima `label` opsional dari caller (default "General")
   *   dan teruskan ke repo dengan urutan argumen yang benar. Konsisten
   *   dengan flow `createPackageMultiUpload`.
   */
  async createPackage(userId, title, documentIds, label = "General") {
    const limit = DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS;

    if (documentIds.length > limit) {
      throw CommonError.BadRequest(`Maksimal ${limit} dokumen per paket.`);
    }

    const docVersionIds = [];
    const docs = await Promise.all(
      documentIds.map((docId) => this.documentRepository.findById(docId, userId))
    );

    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      if (!doc) throw DocumentError.NotFound(`Dokumen dengan ID '${documentIds[i]}' tidak ditemukan.`);
      await this._verifyAccess(doc, userId, `Anda tidak memiliki izin atas dokumen '${doc.title}'.`);
      if (!doc.currentVersionId) throw DocumentError.InvalidVersion("Dokumen tidak memiliki versi aktif.", doc.id);
      if (doc.status === "completed") throw CommonError.BadRequest(`Dokumen '${doc.title}' sudah selesai.`);
      docVersionIds.push(doc.currentVersionId);
    }

    if (docVersionIds.length === 0) throw CommonError.BadRequest("Daftar dokumen tidak boleh kosong.");

    const pkg = await this.packageRepository.createPackageWithDocuments(
      userId,
      title || "Paket Baru",
      label || "General",
      docVersionIds
    );

    // [Redis P2-2] Paket baru → list cache stale.
    await this._invalidatePkgsListCache(userId);

    return pkg;
  }

  /**
   * Membuat paket sekaligus mengunggah file-file baru secara bulk.
   *
   * Strategi: PARTIAL SUCCESS
   * File yang valid tetap tersimpan dan dimasukkan ke paket. File yang gagal
   * validasi (encrypted, image-only, size, dll) dilaporkan per-file ke caller.
   * Paket hanya dibuat jika minimal 1 file berhasil.
   *
   * Response shape:
   *   { package, uploaded: [...], failed: [...], status: "success"|"partial_success" }
   */
  async createPackageMultiUpload(userId, title, label, files) {
    const uploadStartMemory = logMemoryUsage("package.upload.start", {
      userId,
      fileCount: files?.length || 0,
      totalUploadBytes: (files || []).reduce(
        (sum, file) => sum + (file.size || file.buffer?.length || 0),
        0
      ),
    });

    this._validatePackageUploadFiles(files);

    const uploaded = [];
    const failed = [];
    const uploadedPaths = [];

    const processFile = async (file) => {
      const fileName = file.originalname;
      const fileStartMemory = logMemoryUsage("package.upload.file.start", {
        userId,
        fileName,
        fileBytes: file.size || file.buffer?.length || 0,
      });

      let hash, filePath;
      try {
        ({ hash, filePath } = await this._processDocumentUpload(userId, file));
        uploadedPaths.push(filePath);
      } catch (err) {
        failed.push({
          fileName,
          reason: err.message,
          code: err.errorCode || err.code || "VALIDATION_ERROR",
        });
        logMemoryUsage("package.upload.file.failed-validation", {
          userId,
          fileName,
          reason: err.message,
        }, fileStartMemory);
        return;
      }

      try {
        const document = await this.documentRepository.createWithFirstVersion(
          userId,
          fileName,
          filePath,
          hash,
          "PackageItem"
        );
        uploaded.push({
          fileName,
          documentId: document.id,
          versionId: document.currentVersionId,
        });
      } catch (err) {
        await this._safeDeleteUploadedFile(filePath);
        const idx = uploadedPaths.indexOf(filePath);
        if (idx !== -1) uploadedPaths.splice(idx, 1);
        failed.push({
          fileName,
          reason: err.message,
          code: err.errorCode || err.code || "DB_ERROR",
        });
      } finally {
        logMemoryUsage("package.upload.file.end", {
          userId,
          fileName,
          uploaded: uploaded.some((item) => item.fileName === fileName),
        }, fileStartMemory);
      }
    };

    await allSettledWithConcurrency(files, this.uploadConcurrency, processFile);

    if (uploaded.length === 0) {
      await this._cleanupUploadedPackageFiles(uploadedPaths);
      throw CommonError.BadRequest(
        `Semua file gagal divalidasi. Tidak ada dokumen yang bisa disimpan.`,
        { errors: failed }
      );
    }

    const docVersionIds = uploaded.map((u) => u.versionId);

    let pkg;
    try {
      pkg = await this.packageRepository.createPackageWithDocuments(
        userId,
        title || "Paket Multi-Upload",
        label || "General",
        docVersionIds
      );
    } catch (err) {
      await this._cleanupPackageUploadDocuments(uploaded);
      await this._cleanupUploadedPackageFiles(uploadedPaths);
      throw err;
    }

    const status = failed.length === 0 ? "success" : "partial_success";

    // [Redis P2-2] Paket multi-upload baru → list cache stale.
    await this._invalidatePkgsListCache(userId);

    const response = {
      package: pkg,
      uploaded,
      failed,
      status,
      summary: {
        total: files.length,
        success: uploaded.length,
        failed: failed.length,
      },
    };

    logMemoryUsage("package.upload.end", {
      userId,
      packageId: pkg?.id,
      fileCount: files.length,
      uploadedCount: uploaded.length,
      failedCount: failed.length,
    }, uploadStartMemory);

    return response;
  }

  /**
   * Mengambil semua paket milik seorang user dengan server-side pagination.
   * @param {string} userId
   * @param {object} options - { page, limit, status, search }
   *
   * [Redis P2-2] Cache 60 detik. Invalidate di create/update/delete/sign/restore.
   */
  async getAllPackages(userId, { page = 1, limit = 5, status = null, search = null } = {}) {
    return cacheAside(
      _pkgsListCacheKey(userId, page, limit, { status, search }),
      async () => {
        const result = await this.packageRepository.findAllPackages(userId, { page, limit, status, search });
        return {
          data: result.data.map(pkg => ({
            id: pkg.id,
            title: pkg.title,
            label: pkg.label,
            status: pkg.status,
            createdAt: pkg.createdAt,
            documentCount: pkg.documentCount,
            signedCount: pkg.signedCount,
            previewDoc: pkg.previewDoc,
          })),
          meta: result.meta,
        };
      },
      PKGS_LIST_CACHE_TTL_SECONDS,
    );
  }

  /**
   * @private
   * [Redis P2-2] Helper invalidate seluruh paginated cache milik user.
   */
  async _invalidatePkgsListCache(userId) {
    if (!userId) return;
    await invalidatePattern(_pkgsListInvalidationPattern(userId));
  }

  /**
   * @private
   * [Redis P2-1/2] Cross-invalidate docs:list saat package mutation affect
   *   dokumen turunan (PackageItem). Pakai pattern langsung supaya tidak
   *   tergantung circular import dari DocumentUseCases.
   */
  async _invalidateDocsListCacheForUser(userId) {
    if (!userId) return;
    await invalidatePattern(`docs:list:${userId}:*`);
  }

  /**
   * Mengambil detail lengkap isi paket (Dokumen & Versi).
   */
  async getPackageDetails(packageId, userId) {
    const pkg = await this.packageRepository.findPackageById(packageId, userId);
    if (!pkg) throw CommonError.NotFound("Paket tidak ditemukan.");
    return pkg;
  }

  _buildAlreadyCompletedPackageResponse(packageId, pkg) {
    console.info(`[PackageService] Package signing retry resolved as already completed: package=${packageId}`);
    metrics.incr("package_sign.already_completed", { packageId });
    return {
      packageId,
      status: "completed",
      success: pkg.documents.map((packageDoc) => packageDoc.docVersion.document.id),
      failed: [],
      alreadySigned: true,
    };
  }

  async _resolveExistingPackageSigningJob({ userId, packageId, idempotencyKey }) {
    if (!idempotencyKey || !this.signingJobService?.findByIdempotencyKey) return null;

    const existing = await this.signingJobService.findByIdempotencyKey(userId, idempotencyKey);
    if (!existing) return null;

    if (existing.type !== "package" || String(existing.packageId || "") !== String(packageId || "")) {
      throw CommonError.Conflict(
        "Idempotency-Key sudah pernah dipakai untuk request yang berbeda. " +
        "Gunakan key baru untuk submit ulang.",
      );
    }

    return {
      jobId: existing.id,
      status: existing.status,
      reused: true,
      mode: "job",
    };
  }

  async _cleanupPartialFailurePackageSignatures(pkg) {
    if (pkg.status !== "partial_failure") return;

    console.log("[PackageService] Retry signing - cleaning up old signatures from failed attempt...");
    for (const packageDoc of pkg.documents) {
      const doc = packageDoc.docVersion.document;
      if (doc.status === "completed") continue;

      const existingSigs = packageDoc.signatures || [];
      if (existingSigs.length > 0) {
        const sigIds = existingSigs.map((signature) => signature.id);
        await this.packageRepository.deleteSignaturesByIds(sigIds).catch(() => {});
      }
    }
  }

  /**
   * Menandatangani seluruh dokumen dalam sebuah paket (Bulk Signing).
   *
   * Phase 4 dual-path:
   *   - SIGNING_JOB_ENABLED=false: flow lama sync — burn PDF langsung di
   *     request path.
   *   - SIGNING_JOB_ENABLED=true: pre-create signature row per item lalu
   *     enqueue SigningJob package; worker yang melakukan signing per item.
   *
   * @param {string} packageId
   * @param {string} userId
   * @param {Array<object>} signaturesPayload - Array { packageDocId, signatureImageUrl, ... }.
   * @param {string} userIpAddress
   * @param {object|null} [req]
   * @param {string} [auditTrailMode]
   * @param {object} [extras]
   * @param {string|null} [extras.idempotencyKey]
   * @param {string} [extras.signingMode] - "sync" | "job".
   */
  async signPackage(packageId, userId, signaturesPayload, userIpAddress, req = null, auditTrailMode = "embedded", extras = {}) {
    const signStartMemory = logMemoryUsage("package.sign.start", {
      packageId,
      userId,
      signatureCount: signaturesPayload?.length || 0,
      auditTrailMode,
    });

    const pkg = await this.getPackageDetails(packageId, userId);
    if (pkg.status === "completed") {
      return this._buildAlreadyCompletedPackageResponse(packageId, pkg);
    }

    // ── Phase 4 dual-path: idempotent shortcut FIRST ─────────────────
    //
    // Lookup job existing harus SEBELUM partial_failure cleanup, supaya
    // replay request idempotent (key sama) tidak menghapus signature
    // row dari attempt sebelumnya yang masih dipakai job worker yang
    // sedang processing.
    const wantsJob = extras.signingMode
      ? extras.signingMode === "job"
      : this._shouldEnqueueJob();

    if (wantsJob) {
      const existingJobResponse = await this._resolveExistingPackageSigningJob({
        userId,
        packageId,
        idempotencyKey: extras.idempotencyKey,
      });
      if (existingJobResponse) {
        logMemoryUsage("package.sign.end.reused", {
          packageId,
          userId,
          jobId: existingJobResponse.jobId,
        }, signStartMemory);
        return existingJobResponse;
      }
    }

    // Izinkan retry jika status partial_failure. Cleanup dilakukan setelah
    // idempotent shortcut supaya replay tidak mengubah state.
    await this._cleanupPartialFailurePackageSignatures(pkg);
    const user = await this.userService.findById(userId);
    if (!user) throw CommonError.NotFound("User tidak ditemukan.");

    if (wantsJob) {
      const jobResp = await this._enqueuePackageSigningJob({
        pkg,
        userId,
        user,
        signaturesPayload,
        userIpAddress,
        auditTrailMode,
        idempotencyKey: extras.idempotencyKey || null,
      });
      logMemoryUsage("package.sign.end.enqueue", {
        packageId,
        userId,
        jobId: jobResp.jobId,
        itemCount: pkg.documents.length,
      }, signStartMemory);
      return jobResp;
    }

    // ── Sync legacy path ──────────────────────────────────────────────
    return this._executePackageSigningSync({
      pkg,
      packageId,
      userId,
      user,
      signaturesPayload,
      userIpAddress,
      auditTrailMode,
      req,
      signStartMemory,
    });
  }

  /**
   * @private
   */
  _shouldEnqueueJob() {
    return Boolean(this.signingJobService) && isSigningJobEnabled();
  }

  _assertPackageSigningJobReady(idempotencyKey) {
    if (!this.signingJobService) {
      throw CommonError.InternalServerError(
        "signingJobService tidak di-inject; tidak bisa enqueue package signing job.",
      );
    }
    if (!idempotencyKey) {
      throw CommonError.BadRequest(
        "Header 'Idempotency-Key' wajib diisi untuk submit package signing.",
      );
    }
  }

  async _markPackageCompletedWhenNoJobItems(pkg, userId) {
    try {
      await this.packageRepository.updatePackageStatus(pkg.id, "completed");
    } catch (psErr) {
      console.warn(
        `[PackageService] gagal update package status saat semua item sudah completed: ${psErr.message}`,
      );
    }

    await this._invalidatePkgsListCache(userId);
    return {
      packageId: pkg.id,
      status: "completed",
      success: pkg.documents.map((p) => p.docVersion.document.id),
      failed: [],
      alreadySigned: true,
      mode: "sync",
    };
  }

  async _cleanupReusedPackageSigningJobSignatures(enqueueResult, allCreatedSignatureIds) {
    if (!enqueueResult.reused || allCreatedSignatureIds.length === 0) return;

    try {
      await this.packageRepository.deleteSignaturesByIds(allCreatedSignatureIds);
    } catch (cleanupErr) {
      console.warn(
        `[PackageService] cleanup PackageSignature orphan setelah race lose gagal: ${cleanupErr.message}`,
      );
    }
  }

  /**
   * @private
   * Bangun satu job item untuk dokumen paket: validasi limit versi,
   * pastikan ada konfigurasi signature, buat signature row, lalu kembalikan
   * item job + id signature yang dibuat.
   *
   * @returns {Promise<{item: object, createdSignatureIds: string[]}|null>}
   *   null jika dokumen sudah completed (retry case) dan harus di-skip.
   */
  async _buildPackageSigningJobItem({
    packageDoc,
    signaturesPayload,
    user,
    userId,
    userIpAddress,
    auditTrailMode,
    signedAt,
    versionLimit,
  }) {
    const originalDocId = packageDoc.docVersion.document.id;
    const originalVersionId = packageDoc.docVersion.id;
    const docTitle = packageDoc.docVersion.document.title;

    // Skip dokumen yang sudah completed (retry case).
    if (packageDoc.docVersion.document.status === "completed") {
      return null;
    }

    const currentVersionCount = await this.versionRepository.countByDocumentId(originalDocId);
    if (currentVersionCount >= versionLimit) {
      throw DocumentError.RevisionLimitReached(`Batas revisi "${docTitle}" tercapai.`);
    }

    const signaturesForThisDoc = signaturesPayload.filter((sig) => sig.packageDocId === packageDoc.id);
    if (signaturesForThisDoc.length === 0) {
      throw CommonError.BadRequest(`Konfigurasi tanda tangan tidak ditemukan untuk "${docTitle}".`);
    }

    const signaturesToCreate = signaturesForThisDoc.map((sig) => ({
      packageDocumentId: packageDoc.id,
      signerId: userId,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber,
      positionX: sig.positionX,
      positionY: sig.positionY,
      width: sig.width,
      height: sig.height,
      method: sig.method || "canvas",
      category: sig.category || "signing",
      metadata: sig.metadata || undefined,
      ipAddress: userIpAddress,
    }));

    const createdSignatures = await this.packageRepository.createPackageSignatures(signaturesToCreate);
    // Track ids per item supaya bisa cleanup kalau enqueue ternyata
    // reused (race lose) di akhir.
    const createdSignatureIds = createdSignatures.map((s) => s.id);
    const firstSignatureId = createdSignatures[0].id;
    const verificationUrl = buildVerificationUrl(firstSignatureId);
    const displayQrCode = signaturesForThisDoc[0].displayQrCode ?? true;

    const slimSignatures = signaturesForThisDoc.map((sig, index) => ({
      id: createdSignatures[index].id,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber,
      positionX: sig.positionX,
      positionY: sig.positionY,
      width: sig.width,
      height: sig.height,
      method: sig.method || "canvas",
      category: sig.category || "signing",
      signerName: user.name,
      signerEmail: user.email,
      ipAddress: userIpAddress,
      signedAt,
      metadata: sig.metadata || null,
    }));

    return {
      createdSignatureIds,
      item: {
        packageDocumentId: packageDoc.id,
        documentId: originalDocId,
        documentVersionId: originalVersionId,
        firstSignatureId,
        signatures: slimSignatures,
        options: {
          displayQrCode,
          verificationUrl,
          auditTrailMode: auditTrailMode || "embedded",
        },
      },
    };
  }

  /**
   * @private
   * Pre-create signature row per item lalu enqueue job.
   *
   * Pre-creation tetap sync (sama pola dengan sync path) supaya worker
   * tidak perlu PackageRepository hanya untuk createPackageSignatures, dan
   * idempotent retry (Idempotency-Key sama) tetap dapat job + signature
   * row yang sama.
   */
  async _enqueuePackageSigningJob({
    pkg,
    userId,
    user,
    signaturesPayload,
    userIpAddress,
    auditTrailMode,
    idempotencyKey,
  }) {
    this._assertPackageSigningJobReady(idempotencyKey);

    const versionLimit = DOCUMENT_LIMITS.MAX_VERSION_LIMIT;
    const signedAt = new Date();
    const items = [];
    const allCreatedSignatureIds = [];

    for (const packageDoc of pkg.documents) {
      const built = await this._buildPackageSigningJobItem({
        packageDoc,
        signaturesPayload,
        user,
        userId,
        userIpAddress,
        auditTrailMode,
        signedAt,
        versionLimit,
      });

      // Dokumen sudah completed (retry case) → skip tanpa membuat item.
      if (!built) continue;

      items.push(built.item);
      allCreatedSignatureIds.push(...built.createdSignatureIds);
    }

    if (items.length === 0) {
      return this._markPackageCompletedWhenNoJobItems(pkg, userId);
    }

    const enqueueResult = await this.signingJobService.enqueueJob({
      type: "package",
      userId,
      packageId: pkg.id,
      idempotencyKey,
      payloadJson: {
        packageId: pkg.id,
        items,
      },
    });

    // Race protection: kalau enqueue mengembalikan reused=true berarti
    // ada job lain dengan key sama yang sudah dibuat (misalnya request
    // paralel yang barusan menang race). Signature row yang baru kita
    // buat tidak dipakai job manapun → cleanup supaya tidak ada orphan.
    await this._cleanupReusedPackageSigningJobSignatures(enqueueResult, allCreatedSignatureIds);

    return {
      jobId: enqueueResult.jobId,
      status: enqueueResult.status,
      reused: enqueueResult.reused,
      mode: "job",
    };
  }

  /**
   * @private
   * Sync legacy path (flow lama). Tidak diubah behaviour-nya.
   */
  async _executePackageSigningSync({
    pkg,
    packageId,
    userId,
    user,
    signaturesPayload,
    userIpAddress,
    auditTrailMode,
    req,
    signStartMemory,
  }) {
    const results = { success: [], failed: [] };
    const versionLimit = DOCUMENT_LIMITS.MAX_VERSION_LIMIT;
    const signedAt = new Date(); // Satu timestamp konsisten untuk seluruh paket

    // PDF signing is memory-heavy. Process package documents one by one so
    // memory peak stays around one active PDF instead of N parallel PDFs.
    for (const packageDoc of pkg.documents) {
      const originalDocId = packageDoc.docVersion.document.id;
      const docTitle = packageDoc.docVersion.document.title;

      try {
        if (packageDoc.docVersion.document.status === "completed") {
          results.success.push(originalDocId);
          logMemoryUsage("package.sign.item.skip-completed", {
            packageId,
            documentId: originalDocId,
            docTitle,
          }, signStartMemory);
          continue;
        }

        const currentVersionCount = await this.versionRepository.countByDocumentId(originalDocId);
        if (currentVersionCount >= versionLimit) {
          throw DocumentError.RevisionLimitReached(`Batas revisi "${docTitle}" tercapai.`);
        }

        const signaturesForThisDoc = signaturesPayload.filter((sig) => sig.packageDocId === packageDoc.id);
        if (signaturesForThisDoc.length === 0) throw new Error("Konfigurasi tanda tangan tidak ditemukan.");

        await this._signSinglePackageItem(
          userId,
          user,
          packageDoc,
          signaturesForThisDoc,
          userIpAddress,
          signedAt,
          auditTrailMode
        );

        results.success.push(originalDocId);
      } catch (error) {
        console.error(`[PackageService] ❌ Failed signing: ${docTitle}:`, error.message);
        results.failed.push({ documentId: originalDocId, error: error.message });
      }
    }

    const status = results.failed.length === 0 ? "completed" : "partial_failure";
    await this.packageRepository.updatePackageStatus(packageId, status);

    if (this.auditService) {
      await this.auditService.log("SIGN_PACKAGE", userId, packageId, "Menandatangani paket dokumen secara bulk.", req);
    }

    // [Redis P2-2] Status paket berubah → list cache stale (filter `status` affected).
    await this._invalidatePkgsListCache(userId);

    const response = { packageId, status, ...results, mode: "sync" };
    logMemoryUsage("package.sign.end", {
      packageId,
      userId,
      status,
      successCount: results.success.length,
      failedCount: results.failed.length,
    }, signStartMemory);

    return response;
  }

  /**
   * Helper internal untuk memproses signing satu dokumen di dalam paket.
   * @private
   */
  async _signSinglePackageItem(userId, user, packageDoc, signaturesForThisDoc, userIpAddress, signedAt, auditTrailMode) {
    const originalDocId = packageDoc.docVersion.document.id;
    const originalVersionId = packageDoc.docVersion.id;
    const packageId = packageDoc.packageId;
    const docTitle = packageDoc.docVersion.document.title;
    const itemStartMemory = logMemoryUsage("package.sign.item.start", {
      packageId,
      documentId: originalDocId,
      versionId: originalVersionId,
      docTitle,
      signatureCount: signaturesForThisDoc.length,
      auditTrailMode,
    });

    const signaturesToCreate = signaturesForThisDoc.map((sig) => ({
      packageDocumentId: packageDoc.id,
      signerId: userId,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber, positionX: sig.positionX, positionY: sig.positionY,
      width: sig.width, height: sig.height,
      method: sig.method || 'canvas',
      category: sig.category || 'signing',
      metadata: sig.metadata || undefined,
      ipAddress: userIpAddress,
    }));

    const createdSignatures = await this.packageRepository.createPackageSignatures(signaturesToCreate);
    const firstSignatureId = createdSignatures[0].id;
    const createdSignatureIds = createdSignatures.map(s => s.id);

    try {
      // [L-3] Pakai helper terpusat
      const verificationUrl = buildVerificationUrl(firstSignatureId);
      const displayQrCode = signaturesForThisDoc[0].displayQrCode ?? true;

      const signaturesForPdf = signaturesForThisDoc.map((sig, index) => ({
        ...sig,
        id: createdSignatures[index].id,
        signerName: user.name,
        signerEmail: user.email,
        ipAddress: userIpAddress,
        signedAt: signedAt,
      }));

      let signedFileBuffer = null;
      let publicUrl = null;
      let accessCode = null;
      let auditTrailBuffer = null;

      try {
        const generatedPdf = await this.pdfService.generateSignedPdf(
          originalVersionId,
          signaturesForPdf,
          { displayQrCode, verificationUrl, auditTrailMode: auditTrailMode || "embedded" }
        );
        signedFileBuffer = generatedPdf.signedFileBuffer;
        publicUrl = generatedPdf.publicUrl;
        accessCode = generatedPdf.accessCode;
        auditTrailBuffer = generatedPdf.auditTrailBuffer;

        logMemoryUsage("package.sign.item.after-pdf", {
          packageId,
          documentId: originalDocId,
          signedBytes: signedFileBuffer?.length || 0,
          auditTrailBytes: auditTrailBuffer?.length || 0,
        }, itemStartMemory);

        if (accessCode) {
          await this.packageRepository.updateSignature(firstSignatureId, { accessCode });
        }

        const hash = this.hasher.sha256Hex(signedFileBuffer);

        // [L-2] Upload audit trail terpisah via helper terpusat.
        const auditUploader = new AuditTrailUploader(this.fileStorage);
        const auditTrailUrl = await auditUploader.upload(userId, auditTrailBuffer);

        // [H-4] Atomic: create version + updatePackageDocumentVersion + updateDocument
        // dalam 1 transaksi. Bila gagal di tengah, rollback semua agar tidak ada
        // version baru tanpa link ke PackageDocument atau document yang completed
        // tapi currentVersionId-nya stale.
        await this.packageRepository.finalizePackageItemDb({
          packageId,
          documentId: originalDocId,
          oldVersionId: originalVersionId,
          newVersionData: {
            userId,
            url: publicUrl,
            hash,
            signedFileHash: hash,
            auditTrailUrl,
          },
          signedFileUrl: publicUrl,
        });

        const result = { publicUrl, accessCode };
        logMemoryUsage("package.sign.item.end", {
          packageId,
          documentId: originalDocId,
          signedBytes: signedFileBuffer?.length || 0,
          auditTrailBytes: auditTrailBuffer?.length || 0,
        }, itemStartMemory);

        return result;
      } finally {
        signedFileBuffer = null;
        auditTrailBuffer = null;
        signaturesForPdf.length = 0;
      }
    } catch (err) {
      // Rollback: hapus signatures yang sudah dibuat jika proses gagal
      console.warn(`[PackageService] Rollback signatures for doc ${originalDocId}:`, err.message);
      await this.packageRepository.deleteSignaturesByIds(createdSignatureIds).catch(() => { });
      logMemoryUsage("package.sign.item.failed", {
        packageId,
        documentId: originalDocId,
        reason: err.message,
      }, itemStartMemory);
      throw err;
    }
  }

  /**
   * Mengubah judul atau label paket.
   */
  async updatePackage(packageId, userId, data) {
    await this.getPackageDetails(packageId, userId);
    const updated = await this.packageRepository.updatePackage(packageId, data);

    // [Redis P2-2] Title/label change → list cache stale.
    await this._invalidatePkgsListCache(userId);

    return updated;
  }

  /**
   * Menghapus paket secara soft-delete.
   *
   * [SOFT-DELETE] Sebelumnya hard-delete paket + semua dokumen + file fisiknya.
   *   Sekarang: extension mengintercept `delete` paket menjadi update `deletedAt`,
   *   dan tiap dokumen turunan (PackageItem) juga di-soft-delete via
   *   `documentRepository.deleteById`. File TIDAK dihapus agar paket bisa
   *   di-restore. File akan dibersihkan oleh cron cleanup setelah retensi
   *   30 hari (sama seperti dokumen).
   *
   * [FIX SECURITY-M6] Strict-auth: HANYA pemilik paket (`pkg.userId === userId`)
   *   yang boleh menghapus. Sebelumnya `getPackageDetails` (-> `findPackageById`)
   *   meloloskan signer dari salah satu dokumen di paket — yang berarti signer
   *   biasa bisa menghapus seluruh paket + semua dokumen + file fisiknya.
   *   Pola ini selaras dengan `groupDocumentService.deleteGroupDocument` yang
   *   memerlukan OWNER atau ADMIN_GROUP saja.
   */
  async deletePackage(packageId, userId) {
    const pkg = await this.getPackageDetails(packageId, userId);

    if (String(pkg.userId) !== String(userId)) {
      throw CommonError.Forbidden("Hanya pemilik paket yang dapat menghapus paket ini.");
    }

    // Soft delete dokumen-dokumen turunan (PackageItem) — ekstensi akan
    // mengintercept menjadi update deletedAt. File tetap utuh.
    for (const packageDoc of pkg.documents) {
      const docId = packageDoc.docVersion?.document?.id;
      if (!docId) continue;
      try {
        await this.documentRepository.deleteById(docId);
      } catch (e) {
        console.warn(`[PackageService] soft-delete dokumen ${docId} gagal:`, e.message);
      }
    }

    // Soft delete paket itu sendiri (extension intercept).
    await this.packageRepository.deletePackage(packageId);

    if (this.auditService) {
      await this.auditService.log("DELETE_PACKAGE", userId, packageId, "Menghapus paket (soft delete).");
    }

    // [Redis P2-2] Paket dihapus + dokumen turunan juga affect docs list.
    await Promise.all([
      this._invalidatePkgsListCache(userId),
      this._invalidateDocsListCacheForUser(userId),
    ]);

    return true;
  }

  // ── Trash (Soft Delete) — User Self-Service ─────────────────────────────

  /**
   * Mengambil paket milik user yang sudah di-soft-delete.
   */
  async getMyDeletedPackages(userId, { page = 1, limit = 10 } = {}) {
    return this.packageRepository.findDeletedPackages({ page, limit, userId });
  }

  /**
   * Restore paket milik user dari trash.
   * Hanya pemilik yang boleh restore. Saat restore: paket + semua dokumen
   * turunan PackageItem juga ikut ter-restore (deletedAt = null).
   */
  async restoreMyPackage(packageId, userId) {
    const pkg = await this.packageRepository.findDeletedPackageById(packageId);
    if (!pkg) throw CommonError.NotFound("Paket tidak ditemukan di trash.");

    if (String(pkg.userId) !== String(userId)) {
      throw CommonError.Forbidden("Anda hanya bisa me-restore paket milik sendiri.");
    }

    const restored = await this.packageRepository.restorePackage(packageId);

    // [Redis P2-2] Paket kembali → list cache stale (dokumen turunan juga).
    await Promise.all([
      this._invalidatePkgsListCache(userId),
      this._invalidateDocsListCacheForUser(userId),
    ]);

    return restored;
  }
}
