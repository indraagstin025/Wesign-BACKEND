import { DocumentStatus, SignerStatus, GroupRole } from "../config/documentConstants.js";
import CommonError from "../errors/CommonError.js";
import DocumentError from "../errors/DocumentError.js";
import { isSameId } from "../utils/idUtils.js";

/**
 * Business rule untuk dokumen grup.
 *
 * Catatan arsitektur: Policy ini melakukan query ke `groupMemberRepository`
 * untuk cek keanggotaan. Ini pola yang dipakai proyek (repository di-inject
 * ke domain policy) — bukan pure function murni, tapi masih menjaga
 * business rule terpisah dari use case.
 */
export class GroupDocumentPolicy {
  constructor({ groupMemberRepository }) {
    if (!groupMemberRepository) {
      throw CommonError.InternalServerError("GroupDocumentPolicy membutuhkan groupMemberRepository.");
    }

    this.groupMemberRepository = groupMemberRepository;
  }

  async assertCanUploadGroupDocument(groupId, userId) {
    await this._assertGroupMember(
      groupId,
      userId,
      "Anda bukan anggota grup ini, sehingga tidak dapat mengunggah dokumen grup."
    );
  }

  async assertCanAssignDocumentToGroup(document, groupId, userId) {
    if (!document || !isSameId(document.userId, userId)) {
      throw DocumentError.Forbidden(
        "Hanya pemilik dokumen yang dapat memindahkan dokumen ke grup."
      );
    }

    await this._assertGroupMember(
      groupId,
      userId,
      "Anda bukan anggota grup ini, sehingga tidak dapat memindahkan dokumen ke grup."
    );
  }

  async assertCanUnassignDocument(document, userId) {
    await this._assertUploaderOrAdmin(
      document,
      userId,
      "Hanya pengunggah atau admin grup yang dapat membatalkan penugasan grup."
    );
  }

  assertNoSignedSignersForUnassign(signers = []) {
    const signedSigner = signers.find((signer) => signer?.status === SignerStatus.SIGNED);
    if (signedSigner) {
      const signerName = signedSigner.user?.name || signedSigner.userId;
      throw CommonError.BadRequest(
        `Dokumen tidak dapat dikeluarkan dari grup karena signer ${signerName} sudah tanda tangan.`
      );
    }
  }

  async assertCanUpdateSigners(document, userId) {
    await this._assertUploaderOrAdmin(
      document,
      userId,
      "Hanya pengunggah atau admin grup yang dapat mengubah daftar penanda tangan."
    );

    this._assertWorkflowEditable(document.status, "mengubah daftar penanda tangan");
  }

  async assertCanFinalize(document, userId) {
    await this._assertUploaderOrAdmin(
      document,
      userId,
      "Hanya pengunggah atau admin grup yang dapat memfinalisasi dokumen grup."
    );

    if (document.status === DocumentStatus.FINALIZING) {
      throw CommonError.Conflict("Dokumen sedang dalam proses finalisasi.");
    }
    if (document.status === DocumentStatus.ARCHIVED) {
      throw CommonError.BadRequest("Dokumen yang sudah diarsipkan tidak dapat difinalisasi.");
    }
  }

  async assertCanDeleteDocument(document, userId) {
    await this._assertUploaderOrAdmin(
      document,
      userId,
      "Hanya pengunggah atau admin grup yang dapat menghapus dokumen ini."
    );

    if (document?.status === DocumentStatus.FINALIZING) {
      throw CommonError.Conflict(
        "Dokumen sedang dalam proses finalisasi dan tidak dapat dihapus."
      );
    }
  }

  async assertCanRestoreDocument(document, userId) {
    await this._assertUploaderOrAdmin(
      document,
      userId,
      "Hanya pengunggah atau admin grup yang dapat me-restore dokumen ini."
    );
  }

  async _assertGroupMember(groupId, userId, message) {
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) {
      throw CommonError.Forbidden(message || "Anda bukan anggota grup ini.");
    }

    return member;
  }

  async _assertUploaderOrAdmin(document, userId, message) {
    if (!document?.groupId) {
      throw DocumentError.Forbidden(message);
    }

    if (isSameId(document.userId, userId)) return;

    const member = await this.groupMemberRepository.findByGroupAndUser(
      document.groupId,
      userId
    );
    if (member?.role === GroupRole.ADMIN) return;

    throw DocumentError.Forbidden(message);
  }

  _assertWorkflowEditable(status, actionLabel) {
    if (status === DocumentStatus.FINALIZING) {
      throw CommonError.Conflict(
        `Dokumen sedang dalam proses finalisasi dan tidak dapat ${actionLabel}.`
      );
    }
    if (status === DocumentStatus.COMPLETED) {
      throw CommonError.BadRequest(
        `Dokumen sudah selesai dan tidak dapat ${actionLabel}.`
      );
    }
    if (status === DocumentStatus.ARCHIVED) {
      throw CommonError.BadRequest(
        `Dokumen sudah diarsipkan dan tidak dapat ${actionLabel}.`
      );
    }
  }
}

export default GroupDocumentPolicy;