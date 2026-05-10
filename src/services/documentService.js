import DocumentError from "../errors/DocumentError.js";
import CommonError from "../errors/CommonError.js";
import {
  DOCUMENT_STATUS,
  DOCUMENT_TYPES,
  USER_ALLOWED_DOCUMENT_TYPES,
  SIGNED_URL_TTL_SECONDS,
} from "../config/constants.js";

import { sanitizeFilename } from "../utils/fileUtils.js";
import { BaseDocumentService } from "./baseDocumentService.js";

/**
 * Service untuk memproses operasional dokumen personal/umum.
 * Fokus pada manajemen siklus hidup dokumen dari sisi unggah hingga penyelesaian.
 */
export class DocumentService extends BaseDocumentService {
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
  constructor(
    documentRepository,
    versionRepository,
    signatureRepository,
    fileStorage,
    userService,
    groupMemberRepository = null,
    auditService = null,
    io = null
  ) {
    // [FIX #44] Inject `groupMemberRepository` ke base class supaya cabang
    // admin grup di `_verifyAccess` (line ~117) tidak dead. Sebelumnya
    // `super(fileStorage, userService)` tidak meneruskan repo ini -> admin
    // grup tidak bisa akses dokumen group via flow personal.
    super(fileStorage, userService, groupMemberRepository);

    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.signatureRepository = signatureRepository;
    // [FIX #49] auditService dipakai oleh `useOldVersion` untuk mencatat rollback.
    this.auditService = auditService;
    // [FIX #57] io dipakai untuk emit realtime ke room grup; null-safe.
    this.io = io;
  }

  /**
   * @internal
   * [FIX #57] Helper realtime emit ke room grup. Pola sama dengan
   * `groupDocumentService._emitToGroup`. Aman dipanggil tanpa `io`.
   */
  _emitToGroup(groupId, event, data) {
    if (this.io && groupId) {
      this.io.to(`group_${groupId}`).emit(event, data);
    }
  }

  /**
   * Membuat dokumen baru (Personal).
   * Menggunakan pipeline _processDocumentUpload dari Base Class.
   */
  async createDocument(userId, file, title, manualType) {
    // 1. Jalankan pipeline upload (Validasi + Hashing + Upload Storage)
    const { hash, filePath } = await this._processDocumentUpload(userId, file);

    // 2. [FAST-PATH] Cek duplikasi hash & judul di luar transaksi.
    //    Memberikan UX yang baik (tolak sebelum sempat masuk transaksi),
    //    namun TIDAK race-safe — guard sebenarnya ada di
    //    `createWithFirstVersion` (#43).
    const existingVersion = await this.versionRepository.findByUserAndHash(userId, hash);
    if (existingVersion) {
      await this._safeDeleteUploadedFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    // Title duplicate check di-scoped ke lingkup Personal saja:
    // groupId IS NULL (bukan dokumen grup) DAN type !== 'PackageItem' (bukan
    // item paket — yang juga punya groupId IS NULL). Tanpa filter type ini,
    // upload Personal akan ter-blok DOCUMENT_TITLE_EXISTS oleh dokumen yang
    // sebenarnya milik bucket Package.
    const existingTitleDoc = await this.documentRepository.findFirst({
      where: {
        userId,
        title,
        groupId: null,
        type: { not: DOCUMENT_TYPES.PACKAGE_ITEM },
      },
    });
    if (existingTitleDoc) {
      await this._safeDeleteUploadedFile(filePath);
      throw DocumentError.DuplicateTitle(title);
    }

    // 3. [RACE-SAFE PATH] Transaction sudah punya cek dedup di dalamnya
    //    (FIX #43). Bila race menang setelah pre-check di atas, transaction
    //    throw -> kita bersihkan storage agar file orphan tidak menumpuk.
    const finalType = manualType || DOCUMENT_TYPES.GENERAL;
    try {
      return await this.documentRepository.createWithFirstVersion(
        userId,
        title,
        filePath,
        hash,
        finalType
      );
    } catch (err) {
      await this._safeDeleteUploadedFile(filePath);
      throw err;
    }
  }

  /**
   * Mengambil semua dokumen personal milik user.
   */
  async getAllDocuments(userId, search = "", page = 1, limit = 10, status = "") {
    // [FIX #48] error type yang benar (sebelumnya `throw new Error` -> 500 generic)
    if (!userId) throw CommonError.BadRequest("ID user tidak ditemukan.");
    return this.documentRepository.findAllByUserId(userId, search, page, limit, status);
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
      // Lihat catatan di `createDocument`: title check harus di-scoped ke
      // lingkup Personal (bukan PackageItem) supaya rename tidak ter-blok
      // oleh judul item paket milik user yang sama.
      const existingTitleDoc = await this.documentRepository.findFirst({
        where: {
          userId,
          title: updates.title,
          groupId: null,
          type: { not: DOCUMENT_TYPES.PACKAGE_ITEM },
          NOT: { id: documentId },
        },
      });
      if (existingTitleDoc) throw DocumentError.DuplicateTitle(updates.title);
      dataToUpdate.title = updates.title;
    }

    if (updates?.type !== undefined) {
      // [FIX #46] whitelist tipe — user tidak boleh men-set `PackageItem`
      // (membuat dokumen "hilang" dari listing `type: { not: 'PackageItem' }`).
      if (!USER_ALLOWED_DOCUMENT_TYPES.includes(updates.type)) {
        throw CommonError.BadRequest(
          `Tipe dokumen '${updates.type}' tidak diizinkan. Gunakan salah satu dari: ${USER_ALLOWED_DOCUMENT_TYPES.join(", ")}.`
        );
      }
      dataToUpdate.type = updates.type;
    }
    if (!Object.keys(dataToUpdate).length) return document;

    return this.documentRepository.update(documentId, dataToUpdate);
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

    // [FIX SECURITY-M7] Strict-auth: hanya owner yang boleh hapus dokumen personal.
    if (String(document.userId) !== String(userId)) {
      throw DocumentError.Forbidden("Hanya pemilik dokumen yang dapat menghapus dokumen ini.");
    }

    // 1. Break the circular reference first (currentVersionId to null)
    // This is necessary because of the one-to-one relation in schema.prisma
    // that doesn't easily cascade if currentVersionId is pointing to a version we're about to delete.
    await this.documentRepository.update(documentId, { currentVersionId: null });

    // 2. Get ALL version URLs for physical deletion from storage
    const allVersions = await this.versionRepository.findUrlsByDocumentId(document.id);
    for (const version of allVersions) {
      if (version.url) {
        try {
          await this.fileStorage.deleteFile(version.url);
        } catch (err) {
          console.warn(`[Warning] Gagal menghapus file fisik ${version.url}:`, err.message);
        }
      }
    }

    // 3. Delete Document record from DB
    // (This will cascade delete all versions, signatures, etc. in DB based on schema.prisma)
    await this.documentRepository.deleteById(document.id);

    // [FIX SECURITY-L5] Audit log untuk operasi destructive — DELETE_DOCUMENT.
    // Best-effort: kegagalan logging tidak mempengaruhi response (cegah info
    // disclosure & double-error). `auditService` dipasang lewat DI (FIX #49)
    // — bila absent (env minimal/test) cukup di-skip.
    if (this.auditService) {
      try {
        await this.auditService.log(
          "DELETE_DOCUMENT",
          userId,
          documentId,
          `Menghapus dokumen "${document.title}" beserta seluruh riwayat versi.`,
          req
        );
      } catch (err) {
        console.warn("[deleteDocument] audit log gagal:", err?.message);
      }
    }

    return { message: "Dokumen dan semua riwayatnya berhasil dihapus." };
  }

  /**
   * Menghapus versi spesifik dari dokumen personal.
   * Tidak boleh menghapus versi aktif (currentVersion) atau versi terakhir.
   */
  async deleteVersion(documentId, versionId, userId, req = null) {
    const document = await this.getDocumentById(documentId, userId);
    await this._verifyAccess(document, userId, "Anda tidak memiliki izin menghapus versi ini.");

    // [FIX #40] Pakai light variant — hanya butuh `url` + `documentId`,
    // tidak perlu signaturesPersonal/Group/packages.
    const version = await this.versionRepository.findByIdSimple(versionId);
    if (!version || version.documentId !== documentId) {
      throw DocumentError.InvalidVersion(versionId, documentId);
    }

    // [FIX #47] Aturan bisnis disatukan di service-layer
    // 1. Tidak boleh hapus versi yang sedang aktif
    if (document.currentVersionId === versionId) {
      throw DocumentError.DeleteActiveVersionFailed();
    }
    // 2. Tidak boleh hapus versi terakhir (sebelumnya tersembunyi di repo,
    //    sekarang dicek di sini agar repo cukup `delete` saja).
    const totalVersions = await this.versionRepository.countByDocumentId(documentId);
    if (totalVersions <= 1) {
      throw CommonError.BadRequest(
        "Tidak dapat menghapus versi terakhir. Hapus dokumen secara keseluruhan jika tidak diperlukan."
      );
    }

    // Hapus file fisik dari storage (best-effort)
    if (version.url) {
      try {
        await this.fileStorage.deleteFile(version.url);
      } catch (err) {
        console.warn(`[Warning] Gagal menghapus file fisik ${version.url}:`, err.message);
      }
    }

    await this.versionRepository.deleteById(versionId);

    // [FIX SECURITY-L5] Audit log untuk operasi destructive — DELETE_VERSION.
    // Best-effort agar kegagalan logging tidak rollback delete versi.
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
    // 1. Verify existence and ownership
    const document = await this.getDocumentById(documentId, userId);
    
    // 2. Fetch all versions ordered by creation date
    const history = await this.versionRepository.findAllByDocumentId(document.id);
    
    // 3. Map values if needed (ensure they have version numbers)
    // [FIX #50] Numbering eksplisit berbasis `createdAt` ascending — tidak
    // bergantung pada urutan desc dari repository (asumsi rapuh: bila order
    // repo berubah, numbering ikut salah tanpa peringatan).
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
   */
  async useOldVersion(documentId, versionId, userId, req = null) {
    const document = await this.getDocumentById(documentId, userId);
    await this._verifyAccess(document, userId, "Anda tidak memiliki akses membatalkan dokumen ini.");

    // [FIX #40] Pakai light variant — hanya butuh `id`, `url`, `createdAt`
    // untuk rollback (sudah di-order ASC dari repo, jadi tidak perlu sort lagi).
    const allVersions = await this.versionRepository.findAllIdsByDocumentId(documentId);

    if (allVersions.length === 0 || allVersions[0].id !== versionId) {
      throw CommonError.BadRequest("Hanya dapat melakukan rollback ke versi Asli (V1).");
    }

    const v1 = allVersions[0];
    const versionsToRemove = allVersions.slice(1);
    const removedVersionIds = versionsToRemove.map((v) => v.id);

    // [FIX #41] Reset `currentVersionId` ke V1 SEBELUM hapus V2..N — hindari
    // FK constraint error / window state inkonsisten (pola sama dengan #2
    // di `groupDocumentService.rollbackGroupDocument`).
    const updatedDoc = await this.documentRepository.update(documentId, {
      currentVersionId: v1.id,
      status: DOCUMENT_STATUS.PENDING,
      signedFileUrl: null,
    });

    // [FIX SECURITY-M2] Urutan: signature cleanup -> DB delete -> file delete.
    //   Sebelumnya: file delete duluan, baru DB delete. Kalau backend crash
    //   di tengah loop file delete (network/B2 down), `currentVersionId`
    //   sudah V1 di DB tapi record DocumentVersion V2..N masih ada -> state
    //   inkonsisten yang sulit di-recover.
    //
    //   Sekarang: DB delete dilakukan dulu (atomik via deleteManyByIds).
    //   File storage dibersihkan setelahnya (best-effort). Bila crash
    //   mid file-loop -> hanya file orphan di B2, DB tetap konsisten dan
    //   bisa dibersihkan dengan job sweeper terpisah.
    //
    // [FIX #49] Cleanup eksplisit signatures terkait versi yang dihapus.
    //   Schema sudah memakai `onDelete: Cascade`, namun pembersihan eksplisit
    //   membuat intent jelas dan tahan banting bila cascade dihapus di masa depan.
    for (const v of versionsToRemove) {
      if (this.signatureRepository?.deleteBySignerAndVersion) {
        try {
          await this.signatureRepository.deleteBySignerAndVersion(null, v.id);
        } catch (err) {
          console.warn(
            `[Warning] Gagal cleanup signaturePersonal untuk versi ${v.id}:`,
            err.message
          );
        }
      }
    }

    // [FIX SECURITY-M2] DB delete duluan -> state konsisten lebih awal.
    // [FIX #37] Bulk DB delete — satu round-trip, satu transaksi.
    await this.versionRepository.deleteManyByIds(removedVersionIds);

    // [FIX SECURITY-M2] File delete setelah DB sudah konsisten. Best-effort:
    // kegagalan delete file fisik hanya menyisakan orphan di B2, tidak
    // membatalkan rollback yang sudah committed.
    for (const v of versionsToRemove) {
      if (v.url) {
        try {
          await this.fileStorage.deleteFile(v.url);
        } catch (err) {
          console.warn(`[Warning] Gagal menghapus file fisik ${v.url}:`, err.message);
        }
      }
    }

    // [FIX #49] Audit log rollback. Dijalankan setelah seluruh state DB
    // konsisten — kegagalan log tidak boleh membatalkan rollback yang sudah
    // sukses, jadi dibungkus try/catch.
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

    // [FIX #57] Emit realtime untuk dokumen grup. Sebelumnya dilakukan di
    // controller (inkonsisten dengan groupDocumentService yang emit di service).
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
      // [FIX #48] error type yang benar
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }

    const customFilename = isDownload ? sanitizeFilename(document.title) : null;
    // [FIX #51] TTL signed URL via konstanta, bukan magic number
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
    // [FIX #40] Light variant — hanya butuh `url` + `documentId`.
    const version = await this.versionRepository.findByIdSimple(versionId);

    if (!version || version.documentId !== documentId) {
      throw DocumentError.InvalidVersion(versionId, documentId);
    }

    let customFilename = null;
    if (isDownload) {
      const vNum = version.versionNumber || "vX";
      customFilename = sanitizeFilename(`signed-${document.title}-v${vNum}`);
    }

    // [FIX #51] TTL via konstanta
    return this.fileStorage.getSignedUrl(version.url, SIGNED_URL_TTL_SECONDS, customFilename);
  }

  /**
   * Mengambil path internal untuk pemrosesan sistem (AI, dsb).
   */
  async getDocumentFilePath(documentId, userId) {
    const document = await this.getDocumentById(documentId, userId);
    // [FIX #48] error type yang benar (sebelumnya `throw new Error` -> 500 generic)
    if (!document.currentVersionId) {
      throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
    }

    // [FIX #40] Light variant — hanya butuh `url`.
    const version = await this.versionRepository.findByIdSimple(document.currentVersionId);
    if (!version) throw DocumentError.InvalidVersion(document.currentVersionId, documentId);

    return version.url;
  }
}
