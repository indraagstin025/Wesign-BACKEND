import DocumentError from "../errors/DocumentError.js";
import CommonError from "../errors/CommonError.js";
import { DOCUMENT_STATUS, DOCUMENT_TYPES } from "../config/constants.js";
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
   * @param {object} aiService
   */
  constructor(documentRepository, versionRepository, signatureRepository, fileStorage, userService, aiService) {
    // Memanggil constructor Base dengan dependencies yang dibutuhkan untuk pengolahan file
    super(fileStorage, userService);
    
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.signatureRepository = signatureRepository;
    this.aiService = aiService;
  }

  /**
   * Membuat dokumen baru (Personal).
   * Menggunakan pipeline _processDocumentUpload dari Base Class.
   */
  async createDocument(userId, file, title, manualType) {
    // 1. Jalankan pipeline upload (Validasi + Hashing + Upload Storage)
    const { hash, filePath } = await this._processDocumentUpload(userId, file);
    
    // 2. Cek duplikasi hash di lingkup personal
    const existingVersion = await this.versionRepository.findByUserAndHash(userId, hash);
    if (existingVersion) {
      // Jika error, kita hapus file yang baru saja diupload (Opsional tapi bagus untuk kebersihan storage)
      await this.fileStorage.deleteFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    // 3. Cek duplikasi judul (lingkup Personal saja: bukan grup, bukan PackageItem)
    const existingTitleDoc = await this.documentRepository.findFirst({
      where: {
        userId,
        title,
        groupId: null,
        type: { not: DOCUMENT_TYPES.PACKAGE_ITEM },
      },
    });
    if (existingTitleDoc) {
      await this.fileStorage.deleteFile(filePath);
      throw DocumentError.DuplicateTitle(title);
    }

    const finalType = manualType || DOCUMENT_TYPES.GENERAL;
    return this.documentRepository.createWithFirstVersion(userId, title, filePath, hash, finalType);
  }

  /**
   * Mengambil semua dokumen personal milik user.
   */
  async getAllDocuments(userId, search = "", page = 1, limit = 10, status = "") {
    if (!userId) throw new Error("ID user tidak ditemukan.");
    return this.documentRepository.findAllByUserId(userId, search, page, limit, status);
  }

  /**
   * Mengambil satu dokumen berdasarkan ID (Internal check ownership).
   */
  async getDocumentById(documentId, userId) {
    const document = await this.documentRepository.findById(documentId, userId);
    if (!document) throw DocumentError.NotFound(documentId);
    return document;
  }

  /**
   * Update metadata dokumen (Judul/Tipe).
   */
  async updateDocument(documentId, userId, updates) {
    const document = await this.getDocumentById(documentId, userId);
    const dataToUpdate = {};

    if (updates?.title) {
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

    if (updates?.type) dataToUpdate.type = updates.type;
    if (!Object.keys(dataToUpdate).length) return document;

    return this.documentRepository.update(documentId, dataToUpdate);
  }

  /**
   * Menghapus dokumen personal beserta seluruh riwayatnya.
   */
  async deleteDocument(documentId, userId) {
    const document = await this.documentRepository.findByIdSimple(documentId);
    if (!document) throw DocumentError.NotFound("Dokumen tidak ditemukan.");

    // Menggunakan _verifyAccess dari Base Class
    await this._verifyAccess(document, userId, "Anda tidak memiliki izin menghapus dokumen ini.");

    // 1. Break the circular reference first (currentVersionId to null)
    // This is necessary because of the one-to-one relation in schema.prisma 
    // that doesn't easily cascade if currentVersionId is pointing to a version we're about to delete.
    await this.documentRepository.update(documentId, { currentVersionId: null });

    // 2. Get ALL version URLs for physical deletion from storage (Supabase)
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
    return { message: "Dokumen dan semua riwayatnya berhasil dihapus." };
  }

  /**
   * Menghapus versi spesifik dari dokumen personal.
   * Tidak boleh menghapus versi aktif (currentVersion) atau versi terakhir.
   */
  async deleteVersion(documentId, versionId, userId) {
    const document = await this.getDocumentById(documentId, userId);
    await this._verifyAccess(document, userId, "Anda tidak memiliki izin menghapus versi ini.");

    // Ambil detail versi yang ingin dihapus
    const version = await this.versionRepository.findById(versionId);
    if (!version || version.documentId !== documentId) {
      throw DocumentError.InvalidVersion(versionId, documentId);
    }

    // Tidak boleh hapus versi yg sedang aktif
    if (document.currentVersionId === versionId) {
      throw CommonError.BadRequest("Tidak dapat menghapus versi yang sedang aktif. Rollback ke versi lain terlebih dahulu.");
    }

    // Hapus file fisik dari storage
    if (version.url) {
      try {
        await this.fileStorage.deleteFile(version.url);
      } catch (err) {
        console.warn(`[Warning] Gagal menghapus file fisik ${version.url}:`, err.message);
      }
    }

    // Hapus record versi dari DB (repository sudah cek tidak boleh hapus versi terakhir)
    await this.versionRepository.deleteById(versionId);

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
    return history.map((v, index) => ({
      ...v,
      versionNumber: history.length - index, // V1 is oldest, length is newest
    }));
  }

  /**
   * Rollback ke versi asal (Personal).
   */
  async useOldVersion(documentId, versionId, userId) {
    const document = await this.getDocumentById(documentId, userId);
    await this._verifyAccess(document, userId, "Anda tidak memiliki akses membatalkan dokumen ini.");

    const allVersions = await this.versionRepository.findAllByDocumentId(documentId);
    allVersions.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

    if (allVersions.length === 0 || allVersions[0].id !== versionId) {
      throw CommonError.BadRequest("Hanya dapat melakukan rollback ke versi Asli (V1).");
    }

    const v1 = allVersions[0];

    for (let i = 1; i < allVersions.length; i++) {
        if (allVersions[i].url) await this.fileStorage.deleteFile(allVersions[i].url);
        await this.versionRepository.deleteById(allVersions[i].id);
    }

    return this.documentRepository.update(documentId, {
      currentVersionId: v1.id,
      status: DOCUMENT_STATUS.PENDING,
      signedFileUrl: null,
    });
  }

  /**
   * Mendapatkan Signed URL untuk view/download dokumen.
   */
  async getDocumentFileUrl(documentId, userId, isDownload = false) {
    const document = await this.getDocumentById(documentId, userId);
    if (!document.currentVersionId || !document.currentVersion) {
      throw new Error("Dokumen tidak memiliki versi aktif.");
    }

    const customFilename = isDownload ? sanitizeFilename(document.title) : null;
    return this.fileStorage.getSignedUrl(document.currentVersion.url, 60, customFilename);
  }

  /**
   * Mendapatkan Signed URL untuk versi spesifik.
   */
  async getVersionFileUrl(documentId, versionId, userId, isDownload = false) {
    const document = await this.getDocumentById(documentId, userId);
    const version = await this.versionRepository.findById(versionId);

    if (!version || version.documentId !== documentId) {
      throw DocumentError.InvalidVersion(versionId, documentId);
    }

    let customFilename = null;
    if (isDownload) {
      const vNum = version.versionNumber || "vX";
      customFilename = sanitizeFilename(`signed-${document.title}-v${vNum}`);
    }

    return this.fileStorage.getSignedUrl(version.url, 60, customFilename);
  }

  /**
   * Mengambil path internal untuk pemrosesan sistem (AI, dsb).
   */
  async getDocumentFilePath(documentId, userId) {
    const document = await this.getDocumentById(documentId, userId);
    if (!document.currentVersionId) throw new Error("Tidak ada versi aktif.");

    const version = await this.versionRepository.findById(document.currentVersionId);
    if (!version) throw new Error("Data versi tidak ditemukan.");

    return version.url;
  }
}
