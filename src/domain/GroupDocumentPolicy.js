import { DocumentStatus, SignerStatus, GroupRole } from "../config/documentConstants.js";
import { DOCUMENT_TYPES } from "../config/constants.js";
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
    const member = await this._assertGroupMember(
      groupId,
      userId,
      "Anda bukan anggota grup ini, sehingga tidak dapat mengunggah dokumen grup."
    );
    // Audit-GroupDocument H-01: Viewer hanya memiliki akses baca
    if (member.role === GroupRole.VIEWER) {
      throw CommonError.Forbidden(
        "Anggota dengan peran viewer tidak dapat mengunggah dokumen grup."
      );
    }
  }

  async assertCanAssignDocumentToGroup(document, groupId, userId) {
    if (!document || !isSameId(document.userId, userId)) {
      throw DocumentError.Forbidden(
        "Hanya pemilik dokumen yang dapat memindahkan dokumen ke grup."
      );
    }

    // Audit-GroupDocument K-02: Cegah pemindahan dokumen yang masih terikat grup lain atau paket
    if (document.groupId !== null && document.groupId !== undefined) {
      throw CommonError.BadRequest(
        "Dokumen sudah tergabung dalam grup. Lepaskan dari grup sebelumnya terlebih dahulu."
      );
    }
    if (document.type === DOCUMENT_TYPES.PACKAGE_ITEM) {
      throw CommonError.BadRequest(
        "Dokumen bagian dari paket tidak dapat dipindahkan ke grup."
      );
    }

    const member = await this._assertGroupMember(
      groupId,
      userId,
      "Anda bukan anggota grup ini, sehingga tidak dapat memindahkan dokumen ke grup."
    );
    if (member.role === GroupRole.VIEWER) {
      throw CommonError.Forbidden(
        "Anggota dengan peran viewer tidak dapat memindahkan dokumen ke grup."
      );
    }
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

    // Audit-GroupDocument K-01: Uploader yang sudah dikeluarkan dari grup
    // tidak boleh tetap memiliki hak lifecycle atas dokumen grup.
    const member = await this.groupMemberRepository.findByGroupAndUser(
      document.groupId,
      userId
    );
    if (!member) {
      throw DocumentError.Forbidden(message);
    }

    if (member.role === GroupRole.ADMIN) return;
    if (isSameId(document.userId, userId) && member.role !== GroupRole.VIEWER) return;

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