import DocumentError from "../../errors/DocumentError.js";
import CommonError from "../../errors/CommonError.js";
import {
  DOCUMENT_LIMITS,
  DOCUMENT_STATUS,
  DOCUMENT_TYPES,
  USER_ALLOWED_DOCUMENT_TYPES,
  SIGNED_URL_TTL_SECONDS,
} from "../../config/constants.js";

import { sanitizeFilename } from "../../utils/fileUtils.js";
import { DocumentAccessGuard } from "../../domain/DocumentAccessGuard.js";
import { FileUploadPipeline } from "../../infrastructure/upload/FileUploadPipeline.js";
import { StorageCleaner } from "../../infrastructure/storage/StorageCleaner.js";
import { RealtimeEmitter } from "../../infrastructure/realtime/RealtimeEmitter.js";
import { cacheAside, invalidatePattern } from "../../lib/cache.js";
import crypto from "crypto";

/**
 * [Redis P2-1] Cache key + TTL untuk paginated document list.
 *
 * Pattern: `docs:list:{userId}:p{page}:l{limit}:f{filterHash}`
 * - filterHash = MD5 8 char dari `JSON.stringify({ search, status })`
 *   supaya kombinasi filter berbeda → key berbeda (no key collision)
 * - TTL 60 detik = balance antara cache hit ratio dan staleness setelah
 *   create/update/delete (mutation invalidate seluruh `docs:list:{userId}:*`)
 *
 * Trade-off: kalau backend banyak filter unik per user, key explosion. Tapi
 *   typical UI pattern hanya 2-3 filter combination per user → low cardinality.
 */
const DOCS_LIST_CACHE_TTL_SECONDS = 60;

const _hashFilters = (filters) =>
  crypto
    .createHash("md5")
    .update(JSON.stringify(filters))
    .digest("hex")
    .slice(0, 8);

const _docsListCacheKey = (userId, page, limit, filters) =>
  `docs:list:${userId}:p${page}:l${limit}:f${_hashFilters(filters)}`;

const _docsListInvalidationPattern = (userId) => `docs:list:${userId}:*`;

/**
 * Service untuk memproses operasional dokumen personal/umum.
 * Fokus pada manajemen siklus hidup dokumen dari sisi unggah hingga penyelesaian.
 */
export class DocumentUseCases {
  /**
   * @param {object} documentRepository
   * @param {object} versionRepository
   * @param {object} signatureRepository
   * @param {object} fileStorage
   * @param {object} userService
   * @param {object} [groupMemberRepository] - Optional. Diperlukan agar `_verifyAccess`
   *   bisa mengevaluasi cabang admin grup untuk dokumen bertipe `Group`.
   * @param {object} [auditService] - Optional. Untuk mencatat aksi penting (rollback dll).
   * @param {object} [io] - Optional. Socket.io instance. Bila tersedia, service akan
   *   memancarkan event realtime ke room grup pada flow yang menyentuh dokumen grup
   *   (mis. `useOldVersion` rollback). [FIX #57] Sebelumnya emit dilakukan di controller
   *   (inkonsisten dengan flow group yang sudah emit di service). Disatukan di service.
   */
  constructor({
    documentRepository,
    versionRepository,
    signatureRepository,
    fileStorage,
    userService,
    groupMemberRepository = null,
    auditService = null,
    io = null,
    uploadPipeline = null,
    storageCleaner = null,
    accessGuard = null,
    realtimeEmitter = null,
  } = {}) {
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.signatureRepository = signatureRepository;
    this.fileStorage = fileStorage;
    this.userService = userService;
    this.groupMemberRepository = groupMemberRepository;
    this.auditService = auditService;
    this.uploadPipeline = uploadPipeline || new FileUploadPipeline({
      fileStorage,
      maxFileSize: DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE,
    });
    this.storageCleaner = storageCleaner || new StorageCleaner({ fileStorage });
    this.accessGuard = accessGuard || new DocumentAccessGuard({ groupMemberRepository });
    this.realtimeEmitter = realtimeEmitter || new RealtimeEmitter({ io });
  }

  async _processDocumentUpload(userId, file) {
    return this.uploadPipeline.upload(userId, file);
  }

  async _safeDeleteUploadedFile(filePath) {
    return this.storageCleaner.safeDelete(filePath);
  }

  _cleanupUploadedFilesInBackground(filePaths, context = "storage cleanup") {
    const safePaths = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
    if (!safePaths.length) return;

    void (async () => {
      for (const filePath of safePaths) {
        try {
          await this._safeDeleteUploadedFile(filePath);
        } catch (err) {
          console.warn(`[${context}] Gagal cleanup file ${filePath}: ${err.message}`);
        }
      }
    })().catch((err) => {
      console.warn(`[${context}] Background cleanup gagal: ${err.message}`);
    });
  }

  async _verifyAccess(document, userId, errorMessage) {
    return this.accessGuard.verifyAccess(document, userId, errorMessage);
  }

  _emitToGroup(groupId, event, data) {
    this.realtimeEmitter.emitToGroup(groupId, event, data);
  }

  /**
   * Membuat dokumen baru (Personal).
   * Menggunakan pipeline _processDocumentUpload dari Base Class.
   */
  async createDocument(userId, file, title, manualType) {
    const { hash, filePath } = await this._processDocumentUpload(userId, file);

    const existingVersion = await this.versionRepository.findByUserAndHash(userId, hash);
    if (existingVersion) {
      await this._safeDeleteUploadedFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    const existingTitleDoc = await this.documentRepository.findPersonalByTitle(userId, title);
    if (existingTitleDoc) {
      await this._safeDeleteUploadedFile(filePath);
      throw DocumentError.DuplicateTitle(title);
    }

    const finalType = manualType || DOCUMENT_TYPES.GENERAL;
    try {
      const created = await this.documentRepository.createWithFirstVersion(
        userId,
        title,
        filePath,
        hash,
        finalType
      );

      // [Redis P2-1] Invalidate paginated cache supaya document baru
      //   muncul di list segera (next request fetch fresh dari DB).
      await this._invalidateDocsListCache(userId);

      return created;
    } catch (err) {
      await this._safeDeleteUploadedFile(filePath);
      throw err;
    }
  }

  /**
   * Mengambil semua dokumen personal milik user.
   *
   * [Redis P2-1] Cache `docs:list:{userId}:p{page}:l{limit}:f{filterHash}` TTL 60 detik.
   *   Mutation document (create/update/delete/restore) akan invalidate
   *   seluruh `docs:list:{userId}:*` via `invalidatePattern`.
   */
  async getAllDocuments(userId, search = "", page = 1, limit = 10, status = "") {
    if (!userId) throw CommonError.BadRequest("ID user tidak ditemukan.");

    return cacheAside(
      _docsListCacheKey(userId, page, limit, { search, status }),
      () => this.documentRepository.findAllByUserId(userId, search, page, limit, status),
      DOCS_LIST_CACHE_TTL_SECONDS,
    );
  }

  /**
   * @private
   * [Redis P2-1] Helper invalidate seluruh paginated cache milik user.
   *   Dipanggil setiap mutation yang affect document list.
   */
  async _invalidateDocsListCache(userId) {
    if (!userId) return;
    await invalidatePattern(_docsListInvalidationPattern(userId));
  }

  /**
   * Mengambil satu dokumen berdasarkan ID + cek akses user di service layer.
   *
   * [FIX #31, #45] Sebelumnya `documentRepository.findById` melakukan auth
   * sendiri dan return `null` baik untuk "tidak ada" maupun "tidak berwenang"
   * — caller tidak bisa membedakan, dan rule akses tersebar di repo + service
   * (#45 dua sumber kebenaran). Sekarang:
   *   - repo `findById` HANYA mengambil data
   *   - service `getDocumentById` melempar `NotFound` (404) bila record tidak ada
   *   - service `_verifyAccess` melempar `Forbidden` (403) bila user tidak berwenang
   *
   * Semua method `documentService` yang lewat `getDocumentById`
   * (`updateDocument`, `getDocumentFileUrl`, `getVersionFileUrl`,
   * `getDocumentFilePath`, `useOldVersion`, `deleteVersion`) ikut otomatis
   * terlindungi oleh `_verifyAccess`.
   */
  async getDocumentById(documentId, userId) {
    const document = await this.documentRepository.findById(documentId, userId);
    if (!document) throw DocumentError.NotFound(documentId);
    await this._verifyAccess(document, userId);
    return document;
  }

  /**
   * Update metadata dokumen (Judul/Tipe).
   */
  async updateDocument(documentId, userId, updates) {
    const document = await this.getDocumentById(documentId, userId);
    const dataToUpdate = {};

    if (updates?.title) {
      const existingTitleDoc = await this.documentRepository.findPersonalByTitle(
        userId,
        updates.title,
        { excludeDocumentId: documentId }
      );
      if (existingTitleDoc) throw DocumentError.DuplicateTitle(updates.title);
      dataToUpdate.title = updates.title;
    }

    if (updates?.type !== undefined) {
      if (!USER_ALLOWED_DOCUMENT_TYPES.includes(updates.type)) {
        throw CommonError.BadRequest(
          `Tipe dokumen '${updates.type}' tidak diizinkan. Gunakan salah satu dari: ${USER_ALLOWED_DOCUMENT_TYPES.join(", ")}.`
        );
      }
      dataToUpdate.type = updates.type;
    }
    if (!Object.keys(dataToUpdate).length) return document;

    // [H-9] Pakai updateMetadata yang restrictive — defense-in-depth
    // terhadap mass-assignment.
    const updated = await this.documentRepository.updateMetadata(documentId, dataToUpdate);

    // [Redis P2-1] Title/type berubah → list cache stale (filter by status
    //   tidak tergantung type tapi search ya). Invalidate biar konsisten.
    await this._invalidateDocsListCache(userId);

    return updated;
  }

  /**
   * Menghapus dokumen personal beserta seluruh riwayatnya.
   *
   * [FIX SECURITY-M7] Strict-auth: HANYA pemilik dokumen yang boleh menghapus.
   * Sebelumnya pakai `_verifyAccess` (read-permission) yang permissive — lolos
   * untuk personal signer, group signer, package signer/owner, bahkan admin
   * grup. Untuk operasi destructive seperti delete, hanya owner yang boleh.
   * Pola sama dengan `groupDocumentService.deleteGroupDocument` (FIX SECURITY)
   * dan `packageService.deletePackage` (FIX SECURITY-M6) yang sudah dihardening
   * sebelumnya.
   *
   * Catatan: walaupun `findByIdSimple` saat ini mengembalikan dokumen tanpa
   * relasi `signerRequests`/`versions.signaturesPersonal`/`packages` sehingga
   * secara de-facto cek di `_verifyAccess` jatuh ke cabang owner-only, ini
   * adalah kebetulan implementasi. Bila kelak `findByIdSimple` ditambah
   * include relasi tersebut (untuk performance/feature), pengecekan delete
   * akan diam-diam jadi permissive. Cek eksplisit di sini = defense-in-depth.
   */
  async deleteDocument(documentId, userId, req = null) {
    const document = await this.documentRepository.findByIdSimple(documentId);
    if (!document) throw DocumentError.NotFound("Dokumen tidak ditemukan.");

    if (String(document.userId) !== String(userId)) {
      throw DocumentError.Forbidden("Hanya pemilik dokumen yang dapat menghapus dokumen ini.");
    }

    // Soft delete: hanya set deletedAt (extension intercept delete → update deletedAt).
    // File TIDAK dihapus agar dokumen bisa di-restore.
    // File akan dihapus oleh cron cleanup setelah 30 hari di trash.
    await this.documentRepository.deleteById(document.id);

    // [Redis P2-1] Invalidate list cache — dokumen yang dihapus tidak boleh
    //   muncul lagi di paginated list.
    await this._invalidateDocsListCache(userId);

    if (this.auditService) {
      try {
        await this.auditService.log(
          "DELETE_DOCUMENT",
          userId,
          documentId,
          `Menghapus dokumen "${document.title}" (soft delete).`,
          req
        );
      } catch (err) {
        console.warn("[deleteDocument] audit log gagal:", err?.message);
      }
    }

    // [M-7] Bila dokumen punya groupId, emit ke group room agar member lain
    // tahu dokumen baru saja dihapus (sebelumnya hanya emit di
    // `groupDocumentService.deleteGroupDocument`, padahal user juga bisa hapus
    // dokumen grup via personal delete endpoint).
    if (document.groupId) {
      this._emitToGroup(document.groupId, "group_document_update", {
        action: "removed_document",
        document: { id: documentId, title: document.title },
        message: `Dokumen "${document.title}" telah dihapus.`,
      });
    }

    return { message: "Dokumen berhasil dihapus." };
  }

  /**
   * Menghapus versi spesifik dari dokumen personal.
   * Tidak boleh menghapus versi aktif (currentVersion) atau versi terakhir.
   */
  async deleteVersion(documentId, versionId, userId, req = null) {
    const document = await this.getDocumentById(documentId, userId);
    await this._verifyAccess(document, userId, "Anda tidak memiliki izin menghapus versi ini.");

    const version = await this.versionRepository.findMetadataById(versionId);
    if (!version || version.documentId !== documentId) {
      throw DocumentError.InvalidVersion(versionId, documentId);
    }

    if (document.currentVersionId === versionId) {
      throw DocumentError.DeleteActiveVersionFailed();
    }
    const totalVersions = await this.versionRepository.countByDocumentId(documentId);
    if (totalVersions <= 1) {
      throw CommonError.BadRequest(
        "Tidak dapat menghapus versi terakhir. Hapus dokumen secara keseluruhan jika tidak diperlukan."
      );
    }

    if (version.url) {
      await this._safeDeleteUploadedFile(version.url);
    }

    await this.versionRepository.deleteById(versionId);

    if (this.auditService) {
      try {
        await this.auditService.log(
          "DELETE_VERSION",
          userId,
          documentId,
          `Menghapus versi ${versionId} dari dokumen "${document.title}".`,
          req
        );
      } catch (err) {
        console.warn("[deleteVersion] audit log gagal:", err?.message);
      }
    }

    return { message: "Versi dokumen berhasil dihapus." };
  }

  /**
   * Mengambil riwayat versi lengkap dokumen.
   */
  async getDocumentHistory(documentId, userId) {
    const document = await this.getDocumentById(documentId, userId);

    // [QP-6] Pakai light variant — hanya metadata per versi, tanpa signatures/packages.
    const history = await this.versionRepository.findHistoryByDocumentId(document.id);

    const sortedAsc = [...history].sort(
      (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
    );
    const numberById = new Map();
    sortedAsc.forEach((v, idx) => numberById.set(v.id, idx + 1));

    return history.map((v) => ({
      ...v,
      versionNumber: numberById.get(v.id),
    }));
  }

  /**
   * Rollback ke versi asal (Personal).
   *
   * [H-3] DB ops di-bungkus tx via `documentRepository.rollbackToVersion`
   *   (atomic). File fisik dihapus DI LUAR tx setelah commit sukses —
   *   bila DB rollback fails, file tetap utuh; bila file delete fails,
   *   DB sudah konsisten dan file orphan akan dibersihkan cron cleanup.
   */
  async useOldVersion(documentId, versionId, userId, req = null) {
    const document = await this.getDocumentById(documentId, userId);
    await this._verifyAccess(document, userId, "Anda tidak memiliki akses membatalkan dokumen ini.");

    const allVersions = await this.versionRepository.findRollbackCandidatesByDocumentId(documentId);

    if (allVersions.length === 0 || allVersions[0].id !== versionId) {
      throw CommonError.BadRequest("Hanya dapat melakukan rollback ke versi Asli (V1).");
    }

    const versionsToRemove = allVersions.slice(1);
    const removedVersionIds = versionsToRemove.map((v) => v.id);

    // [H-3] Atomic DB ops dalam 1 transaksi.
    const { updatedDoc, removedFileUrls } = await this.documentRepository.rollbackToVersion(
      documentId,
      { targetVersionId: versionId, removedVersionIds }
    );

    // [H-3] File cleanup DI LUAR tx — best-effort, log warning bila gagal.
    // Delete storage berjalan background agar request rollback tidak menunggu
    // Backblaze dan tidak mudah berakhir 499 ketika client timeout/abort.
    this._cleanupUploadedFilesInBackground(
      removedFileUrls,
      `useOldVersion:${documentId}`
    );

    // Status/currentVersion berubah setelah rollback. Tanpa invalidate,
    // daftar dokumen bisa tetap memakai cache lama (mis. status completed)
    // sampai ada mutation lain atau TTL habis.
    await this._invalidateDocsListCache(userId);
    if (document.userId && String(document.userId) !== String(userId)) {
      await this._invalidateDocsListCache(document.userId);
    }

    if (this.auditService) {
      try {
        await this.auditService.log(
          "ROLLBACK_DOCUMENT_VERSION",
          userId,
          documentId,
          `Rollback dokumen "${document.title || documentId}" ke versi asli (V1). ` +
          `${removedVersionIds.length} versi turunan dihapus.`,
          req
        );
      } catch (err) {
        console.warn(`[Warning] Gagal mencatat audit ROLLBACK_DOCUMENT_VERSION:`, err.message);
      }
    }

    if (updatedDoc.groupId) {
      this._emitToGroup(updatedDoc.groupId, "group_document_update", {
        action: "rollback_version",
        documentId: updatedDoc.id,
        message: `Dokumen "${document.title || updatedDoc.id}" dikembalikan ke versi V1.`,
        actorId: userId,
      });
    }

    return updatedDoc;
  }

  /**
   * Mendapatkan Signed URL untuk view/download dokumen.
   */
  async getDocumentFileUrl(documentId, userId, isDownload = false) {
    const document = await this.getDocumentById(documentId, userId);
    if (!document.currentVersionId || !document.currentVersion) {
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }

    const customFilename = isDownload ? sanitizeFilename(document.title) : null;
    return this.fileStorage.getSignedUrl(
      document.currentVersion.url,
      SIGNED_URL_TTL_SECONDS,
      customFilename
    );
  }

  /**
   * Mendapatkan Signed URL untuk versi spesifik.
   */
  async getVersionFileUrl(documentId, versionId, userId, isDownload = false) {
    const document = await this.getDocumentById(documentId, userId);
    const version = await this.versionRepository.findMetadataById(versionId);

    if (!version || version.documentId !== documentId) {
      throw DocumentError.InvalidVersion(versionId, documentId);
    }

    let customFilename = null;
    if (isDownload) {
      const vNum = version.versionNumber || "vX";
      customFilename = sanitizeFilename(`signed-${document.title}-v${vNum}`);
    }

    return this.fileStorage.getSignedUrl(version.url, SIGNED_URL_TTL_SECONDS, customFilename);
  }

  /**
   * Mengambil path internal untuk pemrosesan sistem (AI, dsb).
   */
  async getDocumentFilePath(documentId, userId) {
    const document = await this.getDocumentById(documentId, userId);
    if (!document.currentVersionId) {
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }

    const version = await this.versionRepository.findMetadataById(document.currentVersionId);
    if (!version) throw DocumentError.InvalidVersion(document.currentVersionId, documentId);

    return version.url;
  }

  // ── Trash (Soft Delete) — User Self-Service ─────────────────────────────

  /**
   * Mengambil dokumen milik user yang sudah di-soft-delete.
   *
   * Scope = 'personal' supaya konsisten dengan tab aktif Brankas Dokumen
   * (yang juga sudah filter `groupId: null` & `type != PackageItem` via
   * `DocumentScope.personal`). Dokumen group yang ter-soft-delete tidak akan
   * muncul di sini — restore dilakukan langsung di GroupDetailPage. Dokumen
   * `PackageItem` juga di-skip karena lifecycle-nya menyatu dengan paket.
   */
  async getMyDeletedDocuments(userId, { page = 1, limit = 10 } = {}) {
    return this.documentRepository.findDeleted({ page, limit, userId, scope: "personal" });
  }

  /**
   * Restore dokumen milik user dari trash (Brankas Dokumen → Terhapus).
   *
   * Hanya bisa restore dokumen yang masuk scope personal — yaitu yang
   * `groupId IS NULL` dan `type != PackageItem`. Dokumen grup di-restore via
   * GroupDetailPage; dokumen `PackageItem` ikut lifecycle paket-nya.
   */
  async restoreMyDocument(documentId, userId) {
    // Cari dokumen di trash (bypass auto-filter via explicit deletedAt filter)
    const doc = await this.documentRepository.findDeletedById(documentId);
    if (!doc) throw DocumentError.NotFound("Dokumen tidak ditemukan di trash.");

    if (String(doc.userId) !== String(userId)) {
      throw DocumentError.Forbidden("Anda hanya bisa me-restore dokumen milik sendiri.");
    }

    // Guard: dokumen group / PackageItem harus di-restore lewat jalur masing-masing.
    if (doc.groupId !== null && doc.groupId !== undefined) {
      throw CommonError.BadRequest(
        "Dokumen ini milik grup. Restore dari halaman detail grup."
      );
    }
    if (doc.type === DOCUMENT_TYPES.PACKAGE_ITEM) {
      throw CommonError.BadRequest(
        "Dokumen ini bagian dari paket. Restore paketnya untuk memulihkan dokumen."
      );
    }

    const restored = await this.documentRepository.restore(documentId);

    // [Redis P2-1] Dokumen kembali dari trash → list cache stale.
    await this._invalidateDocsListCache(userId);

    return restored;
  }

  /**
   * Mendapatkan signed URL untuk audit trail PDF terpisah.
   *
   * [Redis P3-4] Cache signed URL by storage path TTL 30 menit (URL
   *   itu sendiri valid 1 jam, jadi cache 30 menit aman tidak return URL
   *   yang sudah expired). Reduce HMAC compute saat banyak user buka
   *   audit trail dokumen yang sama.
   */
  async getAuditTrailUrl(documentId, userId) {
    const document = await this.getDocumentById(documentId, userId);
    const auditTrailPath = document.currentVersion?.auditTrailUrl;

    if (!auditTrailPath) {
      throw CommonError.NotFound("Audit trail tidak tersedia untuk dokumen ini.");
    }

    return cacheAside(
      `signurl:audit:${auditTrailPath}`,
      () => this.fileStorage.getSignedUrl(auditTrailPath, 3600),
      30 * 60, // 30 menit
    );
  }
}
