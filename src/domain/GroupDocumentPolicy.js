import { DOCUMENT_STATUS } from "../config/constants.js";
import CommonError from "../errors/CommonError.js";
import DocumentError from "../errors/DocumentError.js";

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
    if (!document || String(document.userId) !== String(userId)) {
      throw DocumentError.Forbidden("Hanya pemilik dokumen yang dapat memindahkan dokumen ke grup.");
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
    const signedSigner = signers.find((signer) => signer?.status === "SIGNED");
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

    if (document.status === DOCUMENT_STATUS.FINALIZING) {
      throw CommonError.Conflict("Dokumen sedang dalam proses finalisasi.");
    }
    if (document.status === DOCUMENT_STATUS.ARCHIVED) {
      throw CommonError.BadRequest("Dokumen yang sudah diarsipkan tidak dapat difinalisasi.");
    }
  }

  async assertCanDeleteDocument(document, userId) {
    await this._assertUploaderOrAdmin(
      document,
      userId,
      "Hanya pengunggah atau admin grup yang dapat menghapus dokumen ini."
    );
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

    if (String(document.userId) === String(userId)) return;

    const member = await this.groupMemberRepository.findByGroupAndUser(document.groupId, userId);
    if (member?.role === "admin_group") return;

    throw DocumentError.Forbidden(message);
  }

  _assertWorkflowEditable(status, actionLabel) {
    if (status === DOCUMENT_STATUS.FINALIZING) {
      throw CommonError.Conflict(`Dokumen sedang dalam proses finalisasi dan tidak dapat ${actionLabel}.`);
    }
    if (status === DOCUMENT_STATUS.COMPLETED) {
      throw CommonError.BadRequest(`Dokumen sudah selesai dan tidak dapat ${actionLabel}.`);
    }
    if (status === DOCUMENT_STATUS.ARCHIVED) {
      throw CommonError.BadRequest(`Dokumen sudah diarsipkan dan tidak dapat ${actionLabel}.`);
    }
  }
}

export default GroupDocumentPolicy;
