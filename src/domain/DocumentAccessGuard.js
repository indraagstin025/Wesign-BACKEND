import DocumentError from "../errors/DocumentError.js";

export class DocumentAccessGuard {
  constructor({ groupMemberRepository = null } = {}) {
    this.groupMemberRepository = groupMemberRepository;
  }

  async verifyAccess(document, userId, errorMessage) {
    const sUserId = String(userId);

    if (String(document.userId) === sUserId) return;

    const isGroupSigner = document.signerRequests?.some(
      (req) => String(req.userId) === sUserId
    );
    if (isGroupSigner) return;

    const matchesUserSig = (sig) => String(sig.signerId) === sUserId;
    const isPersonalSigner =
      document.versions?.some((v) => v.signaturesPersonal?.some(matchesUserSig)) ||
      document.currentVersion?.signaturesPersonal?.some(matchesUserSig);
    if (isPersonalSigner) return;

    const isPackageSigner = document.currentVersion?.packages?.some(
      (pkgDoc) =>
        (pkgDoc.package && String(pkgDoc.package.userId) === sUserId) ||
        (pkgDoc.signatures && pkgDoc.signatures.length > 0)
    );
    if (isPackageSigner) return;

    if (document.groupId && this.groupMemberRepository) {
      const member = await this.groupMemberRepository.findByGroupAndUser(document.groupId, userId);
      if (member?.role === "admin_group") return;
    }

    throw DocumentError.Forbidden(errorMessage || "Anda tidak memiliki izin mengakses dokumen ini.");
  }

  verifyOwnership(document, userId, errorMessage) {
    if (String(document.userId) === String(userId)) return;
    throw DocumentError.Forbidden(errorMessage || "Hanya pemilik dokumen yang dapat melakukan aksi ini.");
  }
}
