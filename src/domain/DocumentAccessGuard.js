import DocumentError from "../errors/DocumentError.js";
import { GroupRole, SignerStatus } from "../config/documentConstants.js";
import { isSameId } from "../utils/idUtils.js";

/**
 * Access control guard untuk dokumen.
 * Menentukan apakah user berhak mengakses dokumen sebagai:
 *  - owner
 *  - signer personal
 *  - signer grup (bukan rejected/cancelled)
 *  - package signer
 *  - admin grup (kalau dokumen milik grup)
 */
export class DocumentAccessGuard {
  constructor({ groupMemberRepository = null } = {}) {
    this.groupMemberRepository = groupMemberRepository;
  }

  async verifyAccess(document, userId, errorMessage) {
    // Owner check
    if (isSameId(document.userId, userId)) return;

    // Group signer check — bukan REJECTED / CANCELLED
    const isGroupSigner = document.signerRequests?.some((req) => {
      if (!isSameId(req.userId, userId)) return false;
      const status = String(req.status || "").toUpperCase();
      return status !== SignerStatus.REJECTED && status !== SignerStatus.CANCELLED;
    });
    if (isGroupSigner) return;

    // Personal signer check
    const matchesUserSig = (sig) => isSameId(sig.signerId, userId);
    const isPersonalSigner =
      document.versions?.some((v) => v.signaturesPersonal?.some(matchesUserSig)) ||
      document.currentVersion?.signaturesPersonal?.some(matchesUserSig);
    if (isPersonalSigner) return;

    // Package signer check
    //
    // [BUG-35 FIX] Sebelumnya:
    //   (pkgDoc.signatures && pkgDoc.signatures.length > 0)
    // membolehkan SIAPAPUN mengakses dokumen paket asalkan sudah ada
    // minimal 1 signature di sana — bahkan jika signature itu bukan milik
    // user yang request. Ini celah BOLA/IDOR: user B bisa lihat dokumen
    // yang ditandatangani user A di dalam paket user C.
    //
    // Perbaikan: cek apakah user yang request BENAR-BENAR salah satu
    // signer (pkgDoc.signatures[].signerId === userId).
    const isPackageSigner = document.currentVersion?.packages?.some(
      (pkgDoc) =>
        (pkgDoc.package && isSameId(pkgDoc.package.userId, userId)) ||
        (pkgDoc.signatures && pkgDoc.signatures.some((sig) => isSameId(sig.signerId, userId))),
    );
    if (isPackageSigner) return;

    // Admin grup check
    if (document.groupId && this.groupMemberRepository) {
      const member = await this.groupMemberRepository.findByGroupAndUser(document.groupId, userId);
      if (member?.role === GroupRole.ADMIN) return;
    }

    throw DocumentError.Forbidden(errorMessage || "Anda tidak memiliki izin mengakses dokumen ini.");
  }

  verifyOwnership(document, userId, errorMessage) {
    if (isSameId(document.userId, userId)) return;
    throw DocumentError.Forbidden(errorMessage || "Hanya pemilik dokumen yang dapat melakukan aksi ini.");
  }
}

export default DocumentAccessGuard;