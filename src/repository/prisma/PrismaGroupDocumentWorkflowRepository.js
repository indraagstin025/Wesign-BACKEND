import GroupDocumentWorkflowRepository from "../interface/GroupDocumentWorkflowRepository.js";
import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DocumentScope, scopeToWhere } from "../../domain/DocumentScope.js";
import { DocumentStatus, GroupRole } from "../../config/documentConstants.js";
import { DOCUMENT_TYPES } from "../../config/constants.js";
import { isSameId } from "../../utils/idUtils.js";                    // ← TAMBAH
import { assertUuid } from "../../utils/validationUtils.js";

const DEFAULT_TRANSACTION_MAX_WAIT_MS = 10000;
const DEFAULT_TRANSACTION_TIMEOUT_MS = 20000;

function readPositiveIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const TRANSACTION_OPTIONS = {
  maxWait: readPositiveIntEnv("GROUP_DOCUMENT_WORKFLOW_TRANSACTION_MAX_WAIT_MS", DEFAULT_TRANSACTION_MAX_WAIT_MS),
  timeout: readPositiveIntEnv("GROUP_DOCUMENT_WORKFLOW_TRANSACTION_TIMEOUT_MS", DEFAULT_TRANSACTION_TIMEOUT_MS),
};

export class PrismaGroupDocumentWorkflowRepository extends GroupDocumentWorkflowRepository {
  constructor(prisma) {
    super();
    if (!prisma) {
      throw CommonError.InternalServerError("Prisma Client required.");
    }
    this.prisma = prisma;
  }

  async createGroupDocumentAtomic({
    userId,
    groupId,
    title,
    url,
    hash,
    signerUserIds = [],
    maxFiles,
    storageKey = null,
    fileSize = null,
    pageCount = null,
  }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this._lockGroup(tx, groupId);
        const creatorMember = await this._assertMember(tx, groupId, userId, "Anda bukan anggota grup ini.");
        if (creatorMember.role === GroupRole.VIEWER) {
          throw CommonError.Forbidden("Anggota dengan peran viewer tidak dapat mengunggah dokumen grup.");
        }
        await this._assertGroupCapacity(tx, groupId, maxFiles);
        await this._assertGroupHashAvailable(tx, groupId, hash);
        await this._assertGroupTitleAvailable(tx, groupId, title);
        await this._assertAllMembers(tx, groupId, signerUserIds);

        const document = await tx.document.create({
          data: {
            userId,
            groupId,
            title,
            status: signerUserIds.length > 0 ? DocumentStatus.PENDING : DocumentStatus.DRAFT,
          },
        });

        const version = await tx.documentVersion.create({
          data: {
            documentId: document.id,
            versionNumber: 1,
            userId,
            url,
            storageKey,
            fileSize,
            pageCount,
            hash,
          },
        });

        if (signerUserIds.length > 0) {
          await tx.groupDocumentSigner.createMany({
            data: this._uniqueUserIds(signerUserIds).map((signerId) => ({
              documentId: document.id,
              userId: signerId,
              status: "PENDING",
            })),
            skipDuplicates: true,
          });
        }

        return tx.document.update({
          where: { id: document.id },
          data: { currentVersionId: version.id },
          include: { currentVersion: true },
        });
      }, TRANSACTION_OPTIONS);
    } catch (err) {
      this._throwDomainDuplicateError(err, { title, hash });
      if (err instanceof CommonError || err instanceof DocumentError) throw err;
      throw CommonError.DatabaseError(`Gagal membuat dokumen grup secara atomik: ${err.message}`);
    }
  }

  async assignToGroupAtomic({ documentId, groupId, userId, signerUserIds = [], maxFiles }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this._lockGroup(tx, groupId);
        await this._lockDocument(tx, documentId);

        const document = await tx.document.findUnique({
          where: { id: documentId },
          include: { currentVersion: true },
        });
        if (!document || document.deletedAt) throw DocumentError.NotFound(documentId);
        if (!isSameId(document.userId, userId)) {
          throw DocumentError.Forbidden("Hanya pemilik dokumen yang dapat memindahkan dokumen ke grup.");
        }
        if (document.groupId !== null && document.groupId !== undefined) {
          throw CommonError.BadRequest("Dokumen sudah tergabung dalam grup lain.");
        }
        if (document.type === DOCUMENT_TYPES.PACKAGE_ITEM) {
          throw CommonError.BadRequest("Dokumen bagian dari paket tidak dapat dipindahkan ke grup.");
        }
        if (document.status !== DocumentStatus.DRAFT) {
          throw CommonError.BadRequest("Hanya dokumen draft yang bisa dipindahkan.");
        }

        const member = await this._assertMember(tx, groupId, userId, "Anda bukan anggota grup ini.");
        if (member.role === GroupRole.VIEWER) {
          throw CommonError.Forbidden("Anggota dengan peran viewer tidak dapat memindahkan dokumen ke grup.");
        }
        await this._assertGroupCapacity(tx, groupId, maxFiles, { excludeDocumentId: documentId });
        await this._assertGroupTitleAvailable(tx, groupId, document.title, { excludeDocumentId: documentId });
        if (document.currentVersion?.hash) {
          await this._assertGroupHashAvailable(tx, groupId, document.currentVersion.hash, { excludeDocumentId: documentId });
        }
        await this._assertAllMembers(tx, groupId, signerUserIds);

        // Audit-GroupDocument K-02: Bersihkan signer/draft signature lama sebelum dipindah
        if (typeof tx.groupDocumentSigner?.deleteMany === "function") {
          await tx.groupDocumentSigner.deleteMany({ where: { documentId } });
        }
        if (typeof tx.signatureGroup?.deleteMany === "function") {
          await tx.signatureGroup.deleteMany({
            where: {
              documentVersion: { documentId },
            },
          });
        }

        const newStatus = signerUserIds.length > 0 ? DocumentStatus.PENDING : DocumentStatus.DRAFT;
        const updatedDoc = await tx.document.update({
          where: { id: documentId },
          data: { groupId, status: newStatus },
          include: { currentVersion: true },
        });

        if (signerUserIds.length > 0) {
          await tx.groupDocumentSigner.createMany({
            data: this._uniqueUserIds(signerUserIds).map((signerId) => ({
              documentId,
              userId: signerId,
              status: "PENDING",
            })),
            skipDuplicates: true,
          });
        }

        return updatedDoc;
      }, TRANSACTION_OPTIONS);
    } catch (err) {
      this._throwDomainDuplicateError(err, {});
      if (err instanceof CommonError || err instanceof DocumentError) throw err;
      throw CommonError.DatabaseError(`Gagal memindahkan dokumen ke grup secara atomik: ${err.message}`);
    }
  }

  async unassignFromGroupAtomic({ groupId, documentId }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this._lockDocument(tx, documentId);

        const document = await tx.document.findUnique({
          where: { id: documentId },
          select: { id: true, groupId: true, userId: true, title: true },
        });
        if (!document || !isSameId(document.groupId, groupId)) {
          throw DocumentError.NotFound(documentId);
        }

        const signers = await tx.groupDocumentSigner.findMany({
          where: { documentId },
          select: { userId: true, status: true, user: { select: { name: true } } },
        });
        const signedSigner = signers.find((signer) => signer.status === "SIGNED");
        if (signedSigner) {
          const signerName = signedSigner.user?.name || signedSigner.userId;
          throw CommonError.BadRequest(
            `Dokumen tidak dapat dikeluarkan dari grup karena signer ${signerName} sudah tanda tangan.`
          );
        }

        await tx.groupDocumentSigner.deleteMany({ where: { documentId } });

        const updatedDoc = await tx.document.update({
          where: { id: documentId },
          data: {
            groupId: null,
            status: DocumentStatus.DRAFT,
          },
          include: { currentVersion: true },
        });

        return updatedDoc;
      }, TRANSACTION_OPTIONS);
    } catch (err) {
      if (err instanceof CommonError || err instanceof DocumentError) throw err;
      throw CommonError.DatabaseError(`Gagal mengeluarkan dokumen dari grup secara atomik: ${err.message}`);
    }
  }

  async replaceSignersAndStatusAtomic({ groupId, documentId, newUserIds = [] }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this._lockDocument(tx, documentId);

        const document = await tx.document.findUnique({
          where: { id: documentId },
          select: { id: true, groupId: true, userId: true, title: true, status: true },
        });
        if (!document || !isSameId(document.groupId, groupId)) {
          throw DocumentError.NotFound(documentId);
        }
        this._assertEditableStatus(document.status);

        const normalizedNewUserIds = this._uniqueUserIds(newUserIds);
        await this._assertAllMembers(tx, groupId, normalizedNewUserIds);

        const currentSigners = await tx.groupDocumentSigner.findMany({
          where: { documentId },
          select: { userId: true, status: true, user: { select: { name: true } } },
        });
        const currentSignerIds = currentSigners.map((signer) => signer.userId);
        const toAdd = normalizedNewUserIds.filter((id) => !currentSignerIds.includes(id));
        const toRemove = currentSignerIds.filter((id) => !normalizedNewUserIds.includes(id));

        for (const userIdToRemove of toRemove) {
          const signer = currentSigners.find((item) => item.userId === userIdToRemove);
          if (signer?.status === "SIGNED") {
            throw CommonError.BadRequest(`User ${signer.user?.name || signer.userId} sudah tanda tangan.`);
          }
        }

        if (toRemove.length > 0) {
          await tx.groupDocumentSigner.deleteMany({
            where: {
              documentId,
              userId: { in: toRemove },
              status: "PENDING",
            },
          });
        }

        if (toAdd.length > 0) {
          await tx.groupDocumentSigner.createMany({
            data: toAdd.map((userIdToAdd) => ({
              documentId,
              userId: userIdToAdd,
              status: "PENDING",
            })),
            skipDuplicates: true,
          });
        }

        const updatedDoc = await tx.document.update({
          where: { id: documentId },
          data: {
            status: normalizedNewUserIds.length > 0 ? DocumentStatus.PENDING : DocumentStatus.DRAFT,
          },
          include: { currentVersion: true },
        });

        return {
          updatedDoc,
          toAdd,
          toRemove,
        };
      }, TRANSACTION_OPTIONS);
    } catch (err) {
      if (err instanceof CommonError || err instanceof DocumentError) throw err;
      throw CommonError.DatabaseError(`Gagal mengganti signer dokumen grup secara atomik: ${err.message}`);
    }
  }

  async finalizeGroupOutcomeAtomic({
    documentId,
    groupId,
    userId,
    publicUrl,
    signedFileHash,
    storageKey = null,
    auditTrailUrl = null,
    firstSignatureId = null,
    accessCode = null,
    expectedSourceVersionId = null,
  }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this._lockDocument(tx, documentId);

        const document = await tx.document.findUnique({
          where: { id: documentId },
          select: {
            id: true,
            groupId: true,
            userId: true,
            currentVersionId: true,
            status: true,
            signedFileUrl: true,
            signedStorageKey: true,
            deletedAt: true,
            expiresAt: true,
          },
        });
        if (!document || document.deletedAt || !isSameId(document.groupId, groupId)) {
          throw DocumentError.NotFound(documentId);
        }

        if (document.status === DocumentStatus.COMPLETED && document.currentVersionId) {
          const version = await tx.documentVersion.findUnique({
            where: { id: document.currentVersionId },
            select: this._versionSelect(),
          });
          return {
            document,
            version,
            accessCode: accessCode || await this._findFinalAccessCode(tx, documentId),
          };
        }

        if (document.expiresAt && new Date(document.expiresAt) < new Date()) {
          throw CommonError.BadRequest("Dokumen telah kedaluwarsa dan tidak dapat difinalisasi.");
        }

        if (document.status === DocumentStatus.ARCHIVED || document.status === "rejected") {
          throw CommonError.Conflict(`Dokumen berstatus '${document.status}' tidak dapat difinalisasi.`);
        }

        if (
          expectedSourceVersionId &&
          document.currentVersionId &&
          !isSameId(document.currentVersionId, expectedSourceVersionId)
        ) {
          throw CommonError.Conflict(
            "Versi dokumen sumber sudah berubah sebelum finalisasi selesai. Mulai ulang finalisasi pada versi terbaru.",
          );
        }

        if (!publicUrl || !signedFileHash) {
          throw CommonError.InternalServerError("publicUrl dan signedFileHash wajib untuk outcome group finalize.");
        }

        let version = await tx.documentVersion.findFirst({
          where: { signedFileHash },
          select: this._versionSelect(),
        });

        if (version && version.documentId !== documentId) {
          throw CommonError.Conflict("signedFileHash sudah dipakai oleh dokumen lain.");
        }

        if (!version) {
          const lastVersion = await tx.documentVersion.findFirst({
            where: { documentId },
            orderBy: { versionNumber: "desc" },
            select: { versionNumber: true },
          });
          const nextVersionNumber = (lastVersion?.versionNumber || 0) + 1;

          version = await tx.documentVersion.create({
            data: {
              documentId,
              versionNumber: nextVersionNumber,
              userId,
              url: publicUrl,
              storageKey: storageKey || null,
              hash: signedFileHash,
              signedFileHash,
              auditTrailUrl,
            },
            select: this._versionSelect(),
          });
        }

        // Rebind seluruh signature grup berstatus SIGNED dari versi sumber ke
        // versi final bertanda tangan, serta sematkan accessCode (PIN) ke semua
        // signature tersebut agar tidak ada signature yang lolos verifikasi tanpa PIN.
        if (document.currentVersionId && document.currentVersionId !== version.id) {
          await tx.signatureGroup.updateMany({
            where: {
              documentVersionId: document.currentVersionId,
              status: "SIGNED",
              deletedAt: null,
            },
            data: {
              documentVersionId: version.id,
              ...(accessCode ? { accessCode } : {}),
            },
          });
        }

        if (accessCode && firstSignatureId) {
          await tx.signatureGroup.updateMany({
            where: { id: firstSignatureId },
            data: {
              documentVersionId: version.id,
              accessCode,
            },
          });
        }

        const updatedDocument = await tx.document.update({
          where: { id: documentId },
          data: {
            currentVersionId: version.id,
            status: DocumentStatus.COMPLETED,
            signedFileUrl: version.url,
            signedStorageKey: version.storageKey || storageKey || null,
          },
        });

        return {
          document: updatedDocument,
          version,
          accessCode: accessCode || await this._findFinalAccessCode(tx, documentId),
        };
      }, TRANSACTION_OPTIONS);
    } catch (err) {
      if (err instanceof CommonError || err instanceof DocumentError) throw err;
      throw CommonError.DatabaseError(`Gagal finalisasi outcome dokumen grup secara atomik: ${err.message}`);
    }
  }

  async _lockGroup(tx, groupId) {
    const rows = await tx.$queryRaw`
      SELECT "id" FROM "public"."groups"
      WHERE "id" = ${groupId}
      FOR UPDATE
    `;
    if (!rows?.length) {
      throw CommonError.NotFound("Grup tidak ditemukan.");
    }
  }

  async _lockDocument(tx, documentId) {
    assertUuid(documentId, "documentId");
    const rows = await tx.$queryRaw`
      SELECT "id" FROM "public"."documents"
      WHERE "id" = ${documentId}::uuid
      FOR UPDATE
    `;
    if (!rows?.length) {
      throw DocumentError.NotFound(documentId);
    }
  }

  async _assertMember(tx, groupId, userId, message) {
    const member = await tx.groupMember.findFirst({
      where: { groupId, userId },
      select: { id: true, role: true },
    });
    if (!member) {
      throw CommonError.Forbidden(message);
    }
    return member;
  }

  async _assertAllMembers(tx, groupId, userIds = []) {
    const uniqueUserIds = this._uniqueUserIds(userIds);
    if (uniqueUserIds.length === 0) return;

    const members = await tx.groupMember.findMany({
      where: {
        groupId,
        userId: { in: uniqueUserIds },
      },
      select: { userId: true },
    });
    const validIds = new Set(members.map((member) => String(member.userId)));
    const invalidIds = uniqueUserIds.filter((id) => !validIds.has(String(id)));
    if (invalidIds.length > 0) {
      throw CommonError.BadRequest(
        `Penanda tangan berikut bukan anggota grup ini: ${invalidIds.join(", ")}. Tambahkan mereka sebagai anggota terlebih dahulu.`
      );
    }
  }

  async _assertGroupCapacity(tx, groupId, maxFiles, { excludeDocumentId = null } = {}) {
    if (!maxFiles) return;

    const count = await tx.document.count({
      where: {
        groupId,
        ...(excludeDocumentId ? { NOT: { id: excludeDocumentId } } : {}),
      },
    });
    if (count >= maxFiles) {
      throw CommonError.Forbidden("Kapasitas grup penuh.");
    }
  }

  async _assertGroupHashAvailable(tx, groupId, hash, { excludeDocumentId = null } = {}) {
    if (!hash) return;

    const existing = await tx.documentVersion.findFirst({
      where: {
        hash,
        document: {
          ...scopeToWhere(DocumentScope.group(groupId)),
          ...(excludeDocumentId ? { NOT: { id: excludeDocumentId } } : {}),
        },
      },
      select: { id: true },
    });
    if (existing) {
      throw DocumentError.AlreadyExists();
    }
  }

  async _assertGroupTitleAvailable(tx, groupId, title, { excludeDocumentId = null } = {}) {
    const existing = await tx.document.findFirst({
      where: {
        ...scopeToWhere(DocumentScope.group(groupId)),
        title,
        ...(excludeDocumentId ? { NOT: { id: excludeDocumentId } } : {}),
      },
      select: { id: true },
    });
    if (existing) {
      throw DocumentError.DuplicateTitle(title);
    }
  }

  _assertEditableStatus(status) {
    if (status === DocumentStatus.FINALIZING) {
      throw CommonError.Conflict("Dokumen sedang dalam proses finalisasi dan tidak dapat mengubah daftar penanda tangan.");
    }
    if (status === DocumentStatus.COMPLETED) {
      throw CommonError.BadRequest("Dokumen sudah selesai.");
    }
    if (status === DocumentStatus.ARCHIVED) {
      throw CommonError.BadRequest("Dokumen sudah diarsipkan.");
    }
  }

  _versionSelect() {
    return {
      id: true,
      documentId: true,
      versionNumber: true,
      userId: true,
      url: true,
      storageKey: true,
      hash: true,
      signedFileHash: true,
      auditTrailUrl: true,
      createdAt: true,
    };
  }

  async _findFinalAccessCode(tx, documentId) {
    const signature = await tx.signatureGroup.findFirst({
      where: {
        status: "SIGNED",
        accessCode: { not: null },
        requestData: {
          is: { documentId },
        },
      },
      select: { accessCode: true },
      orderBy: { signedAt: "asc" },
    });
    return signature?.accessCode || null;
  }

  _uniqueUserIds(userIds = []) {
    return [...new Set((userIds || []).map(String))];
  }

  _throwDomainDuplicateError(err, { title } = {}) {
    if (err?.code !== "P2002") return;

    const target = Array.isArray(err.meta?.target)
      ? err.meta.target.join(",")
      : String(err.meta?.target || err.message || "");

    if (target.includes("title") || target.includes("documents_group_title_unique")) {
      throw DocumentError.DuplicateTitle(title);
    }

    if (
      target.includes("hash") ||
      target.includes("document_versions_group_hash_unique") ||
      target.includes("scope_group_id")
    ) {
      throw DocumentError.AlreadyExists();
    }
  }
}

export default PrismaGroupDocumentWorkflowRepository;
