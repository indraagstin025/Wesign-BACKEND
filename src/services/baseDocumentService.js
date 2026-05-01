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
   * Menentukan batas ukuran file (Default: 10MB).
   * Bagian Premium sementara dinonaktifkan sesuai permintaan.
   * @protected
   */
  async _getFileSizeLimit(userId) {
    return {
      limit: DOCUMENT_LIMITS.MAX_FILE_SIZE_FREE, // 1GB (Bypassed)
      isPremium: true,
      label: "Unlimited (Bypass Mode)"
    };
  }

  /**
   * Validasi dasar file PDF (format, enkripsi, keaslian).
   * @protected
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
   * @protected
   */
  async _processDocumentUpload(userId, file) {
    // 1. Validasi Konten
    await this._validateFile(file);

    // 2. Cek Ukuran File
    const { limit, label } = await this._getFileSizeLimit(userId);
    if (file.size > limit) {
      throw CommonError.BadRequest(`Ukuran file melebihi batas paket Anda (${label}).`);
    }

    // 3. Generate SHA-256 Hash
    const hash = crypto.createHash("sha256").update(file.buffer).digest("hex");

    // 4. Upload ke Storage
    const filePath = await this.fileStorage.uploadDocument(file, userId);

    return { hash, filePath };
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
