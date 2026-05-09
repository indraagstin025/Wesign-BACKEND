import crypto from "crypto";
import DocumentError from "../errors/DocumentError.js";
import CommonError from "../errors/CommonError.js";
import { DOCUMENT_LIMITS } from "../config/constants.js";
import { isPdfEncrypted, isPdfImageOnly } from "../utils/pdfValidator.js";

/**
 * @file baseDocumentService.js
 * @description Base class untuk operasional dokumen. Menampung logika inti yang digunakan bersama 
 * oleh DocumentService (Personal) dan GroupDocumentService.
 */
export class BaseDocumentService {
  /**
   * @param {Object} fileStorage
   * @param {Object} userService
   * @param {Object} groupMemberRepository
   */
  constructor(fileStorage, userService, groupMemberRepository = null) {
    this.fileStorage = fileStorage;
    this.userService = userService;
    this.groupMemberRepository = groupMemberRepository;
  }

  /**
   * [FIX #52] Validasi dasar file PDF (format, enkripsi, keaslian).
   *
   * **Asumsi penting**: parameter `file` mengikuti bentuk objek yang dihasilkan
   * `multer.memoryStorage()` — yaitu `{ buffer, mimetype, size, originalname }`.
   * Bila middleware multer di-config dengan `diskStorage` atau storage kustom,
   * `file.buffer` akan **undefined** dan validasi `isPdfEncrypted`/`isPdfImageOnly`
   * akan crash karena keduanya membaca buffer langsung.
   *
   * Routes yang memakai service ini sudah dipasangi `multer({ storage: memoryStorage() })`
   * di middleware upload — lihat `src/middlewares/uploadMiddleware.js` (atau setara).
   * Jangan migrasi ke disk storage tanpa juga mengubah `_validateFile`,
   * `_processDocumentUpload`, dan `crypto.createHash(...).update(file.buffer)`
   * di method ini & turunan-nya.
   *
   * @protected
   * @param {{ buffer: Buffer, mimetype: string, size: number, originalname?: string }} file
   * @throws {CommonError.BadRequest} bila file tidak valid / bukan PDF / image-only
   * @throws {DocumentError} bila PDF ter-encrypt
   */
  async _validateFile(file) {
    if (!file || !file.buffer || file.size === 0) {
      throw CommonError.BadRequest("File dokumen tidak valid atau kosong.");
    }
    if (file.mimetype !== "application/pdf") {
      throw CommonError.BadRequest("Hanya file PDF yang diperbolehkan.");
    }

    try {
      if (await isPdfEncrypted(file.buffer)) {
        throw DocumentError.EncryptedFileNotAllowed("File PDF terproteksi password tidak diperbolehkan.");
      }
      if (await isPdfImageOnly(file.buffer)) {
        throw CommonError.BadRequest("PDF hasil scan (Hanya Gambar) ditolak. Butuh Digital PDF.");
      }
    } catch (error) {
      if (error instanceof DocumentError || error.status) throw error;
      throw CommonError.BadRequest(error.message || "Gagal memvalidasi konten PDF.");
    }
  }

  /**
   * Pipeline lengkap pengolahan file: Validasi -> Cek Ukuran -> Hashing -> Upload.
   * Mengembalikan hash dan path file fisik.
   *
   * [FIX #53] Sebelumnya method ini memanggil `_getFileSizeLimit(userId)` yang
   * adalah dead code: selalu return limit `MAX_FILE_SIZE_FREE` (Bypass Mode)
   * tanpa peduli status premium user. Karena fitur Premium **tidak akan
   * diimplementasikan** untuk saat ini, batas file di-inline langsung.
   * Saat fitur Premium diintroduksi nanti, panggil `userService.isUserPremium`
   * dan ganti konstanta sesuai paket — pola yang sama dengan `userService.getUserLimits`.
   *
   * @protected
   * @param {string} userId - dipertahankan di signature untuk back-compat &
   *   future-proofing; saat ini tidak dipakai untuk size limit.
   * @param {object} file - hasil multer memoryStorage (lihat `_validateFile`).
   * @returns {Promise<{hash: string, filePath: string}>}
   */
  async _processDocumentUpload(userId, file) {
    // 1. Validasi Konten
    await this._validateFile(file);

    // 2. Cek Ukuran File (inline; FIX #53)
    if (file.size > DOCUMENT_LIMITS.MAX_FILE_SIZE) {
      const labelMb = Math.round(DOCUMENT_LIMITS.MAX_FILE_SIZE / (1024 * 1024));
      throw CommonError.BadRequest(`Ukuran file melebihi batas (${labelMb} MB).`);
    }

    // 3. Generate SHA-256 Hash
    const hash = crypto.createHash("sha256").update(file.buffer).digest("hex");

    // 4. Upload ke Storage
    const filePath = await this.fileStorage.uploadDocument(file, userId);

    return { hash, filePath };
  }

  /**
   * @internal
   * Best-effort cleanup file storage; tidak melempar error.
   *
   * Dipakai oleh subclass (DocumentService, GroupDocumentService, PackageService)
   * saat dedup pre-check / transaction gagal — supaya file yang sudah di-upload
   * ke storage (Supabase / Backblaze B2) ikut dihapus dan tidak menjadi orphan.
   *
   * Sebelumnya method ini hanya didefinisikan di `DocumentService`, sehingga
   * `PackageService.createPackageMultiUpload` & method lain di subclass lain
   * memanggil `this._safeDeleteUploadedFile(...)` -> `TypeError: not a function`.
   * Dipindahkan ke base class supaya semua subclass otomatis dapat method ini.
   *
   * @protected
   * @param {string} filePath - path file di storage (mis. `documents/<uuid>/<file>.pdf`)
   */
  async _safeDeleteUploadedFile(filePath) {
    if (!filePath) return;
    try {
      await this.fileStorage.deleteFile(filePath);
    } catch (e) {
      console.warn(`[Warning] Gagal cleanup file storage ${filePath}:`, e.message);
    }
  }

  /**
   * Verifikasi akses (Pemilik Dokumen, Peserta (Signers), atau Admin Grup).
   * @protected
   */
  async _verifyAccess(document, userId, errorMessage) {
    const sUserId = String(userId);

    // 1. Cek kepemilikan langsung
    if (String(document.userId) === sUserId) return;

    // 2. Cek jika user adalah salah satu penandatangan (Recipient)
    // Cek pada SignerRequests (Grup)
    const isGroupSigner = document.signerRequests && document.signerRequests.some(req => String(req.userId) === sUserId);
    if (isGroupSigner) return;

    // Cek pada Personal Signatures (Deep Check: Signer di versi mana pun).
    //
    // [FIX #42] Sebelumnya: `document.versions?.some(v => v.signaturesPersonal?.length > 0)`
    // tidak memfilter `signerId === userId`. Konsekuensi: bila caller pakai
    // `findByIdSimple` (atau include yang tidak pre-filter `where: { signerId: userId }`),
    // SIAPA PUN bisa lolos sebagai "personal signer" hanya karena dokumen tersebut
    // pernah ditandatangani oleh user lain. Bug security latent.
    //
    // Sekarang: kedua cabang `.some()` HARUS memfilter `sig.signerId === userId`.
    const matchesUserSig = (sig) => String(sig.signerId) === sUserId;
    const isPersonalSigner =
      document.versions?.some((v) => v.signaturesPersonal?.some(matchesUserSig)) ||
      document.currentVersion?.signaturesPersonal?.some(matchesUserSig);
    if (isPersonalSigner) return;

    // Cek pada Package Signatures (Full: Signer atau Pemilik Paket)
    const isPackageSigner = document.currentVersion?.packages?.some(pkgDoc => 
      (pkgDoc.package && String(pkgDoc.package.userId) === sUserId) || 
      (pkgDoc.signatures && pkgDoc.signatures.length > 0)
    );
    if (isPackageSigner) return;

    // 3. Cek jika user adalah admin grup dokumen tersebut
    if (document.groupId && this.groupMemberRepository) {
      const member = await this.groupMemberRepository.findByGroupAndUser(document.groupId, userId);
      if (member && member.role === "admin_group") return;
    }

    throw DocumentError.Forbidden(errorMessage || "Anda tidak memiliki izin mengakses dokumen ini.");
  }
}
