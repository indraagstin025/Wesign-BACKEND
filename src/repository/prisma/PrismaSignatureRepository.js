import SignatureRepository from "../interface/SignatureRepository.js";
import CommonError from "../../errors/CommonError.js";
import { normalizeSignatureStatus } from "../../config/constants.js";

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
   * [SP-1] Batch create signatures — 1 round-trip instead of N.
   * @param {object[]} dataArray
   * @returns {Promise<object[]>} Array of created signatures with IDs
   */
  async createMany(dataArray) {
    try {
      // Validasi method sebelum kirim ke Prisma
      const VALID_METHODS = ['canvas', 'typed', 'upload', 'qrcode', 'initial', 'stamp', 'text', 'date'];
      for (const data of dataArray) {
        // 'signature' dari frontend di-map ke 'canvas' di database
        if (data.method === 'signature') data.method = 'canvas';

        if (data.method && !VALID_METHODS.includes(data.method)) {
          console.warn(`[PrismaSignatureRepository] Invalid method "${data.method}", falling back to "canvas"`);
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

      if (this.prisma.signaturePersonal.createManyAndReturn) {
        return await this.prisma.signaturePersonal.createManyAndReturn({
          data: dataArray.map(mapItem),
        });
      }

      // Fallback: createMany + findMany
      await this.prisma.signaturePersonal.createMany({
        data: dataArray.map(mapItem),
      });

      // Fetch back by documentVersionId + signerId (unique enough for this batch)
      return await this.prisma.signaturePersonal.findMany({
        where: {
          documentVersionId: dataArray[0].documentVersionId,
          signerId: dataArray[0].userId,
        },
        orderBy: [
          { signedAt: { sort: "desc", nulls: "last" } },
          { id: "desc" }
        ],
        take: dataArray.length,
      });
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
                select: { id: true, title: true, userId: true },
              },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil signature untuk verifikasi: ${err.message}`);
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
