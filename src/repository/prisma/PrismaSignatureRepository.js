import SignatureRepository from "../interface/SignatureRepository.js";
import CommonError from "../../errors/CommonError.js";
import { normalizeSignatureStatus } from "../../config/constants.js";
// [BUG-32b FIX] Import whitelist method dari single source of truth.
import { SIGNATURE_VALID_METHODS_LIST } from "../../config/documentConstants.js";
import logger from "../../utils/logger.js";

export class PrismaSignatureRepository extends SignatureRepository {
  constructor(prisma) {
    super();
    this.prisma = prisma;
  }

  async create(data) {
    try {
      const { documentVersionId, userId, ...rest } = data;
      const status = normalizeSignatureStatus(rest.status || (rest.signedAt ? "SIGNED" : "DRAFT"));
      const signedAt = rest.signedAt !== undefined
        ? rest.signedAt
        : (status === "SIGNED" ? new Date() : null);

      return await this.prisma.signaturePersonal.create({
        data: {
          documentVersion: { connect: { id: documentVersionId } },
          signer: { connect: { id: userId } },
          pageNumber: rest.pageNumber,
          positionX: parseFloat(rest.positionX),
          positionY: parseFloat(rest.positionY),
          width: parseFloat(rest.width || 0),
          height: parseFloat(rest.height || 0),
          signatureImageUrl: rest.signatureImageUrl || "",
          storageKey: rest.storageKey || null,
          consentText: rest.consentText || null,
          consentTimestamp: rest.consentTimestamp ? new Date(rest.consentTimestamp) : null,
          signerPublicKey: rest.signerPublicKey || null,
          method: rest.method || "canvas",
          category: rest.category || "signing",
          metadata: rest.metadata || undefined,
          status,
          signedAt,
          ipAddress: rest.ipAddress || null,
          userAgent: rest.userAgent || null,
          accessCode: rest.accessCode || null,
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal membuat signature: ${err.message}`);
    }
  }

  /**
   * [SP-1] Batch create signatures dalam SATU transaksi dengan **jaminan
   * urutan** hasil sesuai urutan input.
   *
   * [BUG-36 FIX] Sebelumnya memakai `createManyAndReturn` (Prisma 5.14+) yang
   * mengembalikan row dalam urutan **arbitrary** — Prisma tidak menjamin
   * urutan return. Caller (`DocumentSignatureUseCases._buildPersonalSignaturesForPdf`)
   * melakukan index-based mapping `createdSignatures[i].id` → ID signature
   * bisa tertukar antar posisi, sehingga PDF final menampilkan tanda tangan
   * di koordinat yang salah dan audit trail merujuk signer yang salah.
   *
   * Fallback lama `createMany + findMany` juga bermasalah:
   *   - Filter hanya `documentVersionId + signerId` → kalau ada signature
   *     lain di version sama (mis. retry), bisa tercampur.
   *   - `orderBy signedAt desc` → semua signature dalam batch punya
   *     `signedAt` sama (dibuat bersamaan), jadi urutan efektif by `id desc`
   *     — kebalikan urutan input.
   *
   * Perbaikan: selalu pakai `$transaction([...])`. Prisma **menjamin**
   * urutan array hasil sama dengan urutan array promise input.
   *
   * Trade-off: N individual INSERT dalam 1 transaksi (bukan 1 bulk).
   * Untuk personal signing (biasanya ≤3 signature per request), dampak
   * performa negligible dibanding risiko data integrity.
   *
   * @param {object[]} dataArray
   * @returns {Promise<object[]>} Array of created signatures dengan urutan
   *   **dijamin identik** dengan `dataArray`.
   */
  async createMany(dataArray) {
    try {
      // Validasi method sebelum kirim ke Prisma.
      // [BUG-32b FIX] Pakai SIGNATURE_VALID_METHODS_LIST dari documentConstants
      // sebagai single source of truth. Legacy alias 'signature' → 'canvas'
      // tetap dipertahankan untuk backward compat.
      for (const data of dataArray) {
        if (data.method === 'signature') data.method = 'canvas';

        if (data.method && !SIGNATURE_VALID_METHODS_LIST.includes(data.method)) {
          logger.warn(`[PrismaSignatureRepository] Invalid method "${data.method}", falling back to "canvas"`);
          data.method = 'canvas';
        }
      }

      const mapItem = (data) => {
        const status = normalizeSignatureStatus(data.status || "SIGNED");
        const signedAt = data.signedAt !== undefined
          ? data.signedAt
          : (status === "SIGNED" ? new Date() : null);
        return {
          documentVersionId: data.documentVersionId,
          signerId: data.userId,
          pageNumber: data.pageNumber,
          positionX: parseFloat(data.positionX),
          positionY: parseFloat(data.positionY),
          width: parseFloat(data.width || 0),
          height: parseFloat(data.height || 0),
          signatureImageUrl: data.signatureImageUrl || "",
          storageKey: data.storageKey || null,
          consentText: data.consentText || null,
          consentTimestamp: data.consentTimestamp ? new Date(data.consentTimestamp) : null,
          signerPublicKey: data.signerPublicKey || null,
          method: data.method || "canvas",
          category: data.category || "signing",
          metadata: data.metadata || undefined,
          status,
          signedAt,
          ipAddress: data.ipAddress || null,
          userAgent: data.userAgent || null,
        };
      };

      // [BUG-36 FIX] WAJIB gunakan $transaction([...]) — urutan hasil dijamin.
      // JANGAN pakai createManyAndReturn (urutan arbitrary).
      // JANGAN pakai createMany + findMany (filter bisa tercampur).
      return await this.prisma.$transaction(
        dataArray.map((data) => this.prisma.signaturePersonal.create({ data: mapItem(data) }))
      );
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal membuat batch signatures: ${err.message}`);
    }
  }

  async findById(id) {
    try {
      return await this.prisma.signaturePersonal.findUnique({
        where: { id },
        include: {
          signer: true,
          documentVersion: { include: { document: true } },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil signature: ${err.message}`);
    }
  }

  /**
   * [SP-2] Light variant untuk verification flow — hanya field yang dibutuhkan
   * oleh VerificationService._formatVerificationMetadata.
   */
  async findByIdForVerification(id) {
    try {
      return await this.prisma.signaturePersonal.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          deletedAt: true,
          signedAt: true,
          ipAddress: true,
          accessCode: true,
          retryCount: true,
          lockedUntil: true,
          signer: {
            select: { id: true, name: true, email: true },
          },
          documentVersion: {
            select: {
              id: true,
              url: true,
              hash: true,
              signedFileHash: true,
              document: {
                select: {
                  id: true,
                  title: true,
                  userId: true,
                  status: true,
                  deletedAt: true,
                  currentVersionId: true,
                  currentVersion: {
                    select: { id: true, url: true, signedFileHash: true },
                  },
                },
              },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil signature untuk verifikasi: ${err.message}`);
    }
  }

  /**
   * Memindahkan ikatan signature personal ke versi PDF final yang sudah
   * ditandatangani dan menyematkan accessCode (PIN) ke seluruh signature
   * dalam batch finalisasi agar tidak ada signature yang bisa diverifikasi
   * tanpa PIN.
   */
  async rebindToSignedVersion(signatureIds, newVersionId, { accessCode = null, transaction = null } = {}) {
    const ids = Array.isArray(signatureIds) ? signatureIds.filter(Boolean) : [];
    if (ids.length === 0 || !newVersionId) return { count: 0 };

    const client = transaction || this.prisma;
    try {
      return await client.signaturePersonal.updateMany({
        where: {
          id: { in: ids },
          deletedAt: null,
        },
        data: {
          documentVersionId: newVersionId,
          status: "SIGNED",
          ...(accessCode ? { accessCode } : {}),
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal memindahkan signature ke versi final: ${err.message}`);
    }
  }

  async findAllByVersionId(documentVersionId) {
    try {
      return await this.prisma.signaturePersonal.findMany({
        where: { documentVersionId },
        include: { signer: true },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil signatures: ${err.message}`);
    }
  }

  async findFinalAccessCodeByDocumentId(documentId) {
    try {
      const signature = await this.prisma.signaturePersonal.findFirst({
        where: {
          status: "SIGNED",
          accessCode: { not: null },
          documentVersion: {
            documentId,
          },
        },
        select: { accessCode: true },
        orderBy: { signedAt: "asc" },
      });

      return signature?.accessCode || null;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil access code tanda tangan personal: ${err.message}`);
    }
  }

  async update(id, data) {
    try {
      const updateData = {};
      if (data.positionX !== undefined) updateData.positionX = parseFloat(data.positionX);
      if (data.positionY !== undefined) updateData.positionY = parseFloat(data.positionY);
      if (data.width !== undefined) updateData.width = parseFloat(data.width);
      if (data.height !== undefined) updateData.height = parseFloat(data.height);
      if (data.pageNumber !== undefined) updateData.pageNumber = data.pageNumber;
      if (data.signatureImageUrl !== undefined) updateData.signatureImageUrl = data.signatureImageUrl;
      if (data.storageKey !== undefined) updateData.storageKey = data.storageKey;
      if (data.consentText !== undefined) updateData.consentText = data.consentText;
      if (data.consentTimestamp !== undefined) {
        updateData.consentTimestamp = data.consentTimestamp ? new Date(data.consentTimestamp) : null;
      }
      if (data.signerPublicKey !== undefined) updateData.signerPublicKey = data.signerPublicKey;
      if (data.method !== undefined) updateData.method = data.method;
      if (data.status !== undefined) {
        updateData.status = normalizeSignatureStatus(data.status);
        if (updateData.status === "SIGNED" && data.signedAt === undefined) {
          updateData.signedAt = new Date();
        }
      }
      if (data.signedAt !== undefined) updateData.signedAt = data.signedAt;
      if (data.accessCode !== undefined) updateData.accessCode = data.accessCode;
      if (data.retryCount !== undefined) updateData.retryCount = data.retryCount;
      if (data.lockedUntil !== undefined) updateData.lockedUntil = data.lockedUntil;

      return await this.prisma.signaturePersonal.update({
        where: { id },
        data: updateData,
      });
    } catch (error) {
      if (error.code === "P2025") return null;
      throw CommonError.DatabaseError(`Gagal update signature: ${error.message}`);
    }
  }

  /**
   * [SS-3] Pakai `delete` (bukan `deleteMany`) untuk single PK.
   */
  async delete(id) {
    try {
      await this.prisma.signaturePersonal.delete({ where: { id } });
      return { count: 1 };
    } catch (err) {
      if (err.code === "P2025") return { count: 0 };
      throw CommonError.DatabaseError(`Gagal menghapus signature: ${err.message}`);
    }
  }

  /**
   * [SB-1] Bulk delete signatures by IDs — untuk rollback on failure.
   */
  async deleteManyByIds(ids) {
    if (!ids || ids.length === 0) return { count: 0 };
    try {
      return await this.prisma.signaturePersonal.deleteMany({
        where: { id: { in: ids } },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghapus batch signatures: ${err.message}`);
    }
  }

  /**
   * Delete By Signer & Version.
   */
  async deleteBySignerAndVersion(userId, documentVersionId) {
    try {
      const whereCondition = { documentVersionId };
      if (userId) whereCondition.signerId = userId;

      return await this.prisma.signaturePersonal.deleteMany({
        where: whereCondition,
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghapus signatures by signer/version: ${err.message}`);
    }
  }
}

export default PrismaSignatureRepository;