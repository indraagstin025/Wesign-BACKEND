import DocumentError from "../errors/DocumentError.js";
import { isSameId } from "../utils/idUtils.js";

/**
 * Access control guard untuk dokumen.
 * Menentukan apakah user berhak mengakses dokumen sebagai:
 *  - owner
 *  - signer personal
 *  - package signer
 */
export class DocumentAccessGuard {
  async verifyAccess(document, userId, errorMessage) {
    // Owner check
    if (isSameId(document.userId, userId)) return;

    // Personal signer check
    const matchesUserSig = (sig) => isSameId(sig.signerId, userId);
    const isPersonalSigner =
      document.versions?.some((v) => v.signaturesPersonal?.some(matchesUserSig)) ||
      document.currentVersion?.signaturesPersonal?.some(matchesUserSig);
    if (isPersonalSigner) return;

    // Package signer check
    const isPackageSigner = document.currentVersion?.packages?.some(
      (pkgDoc) =>
        (pkgDoc.package && isSameId(pkgDoc.package.userId, userId)) ||
        (pkgDoc.signatures && pkgDoc.signatures.some((sig) => isSameId(sig.signerId, userId))),
    );
    if (isPackageSigner) return;

    throw DocumentError.Forbidden(errorMessage || "Anda tidak memiliki izin mengakses dokumen ini.");
  }

  verifyOwnership(document, userId, errorMessage) {
    if (isSameId(document.userId, userId)) return;
    throw DocumentError.Forbidden(errorMessage || "Hanya pemilik dokumen yang dapat melakukan aksi ini.");
  }
}

export default DocumentAccessGuard;