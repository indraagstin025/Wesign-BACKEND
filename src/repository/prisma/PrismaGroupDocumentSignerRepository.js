import GroupDocumentSignerRepository from "../interface/GroupDocumentSignerRepository.js";
import CommonError from "../../errors/CommonError.js";
import { SignerStatus } from "../../config/documentConstants.js";   // ← TAMBAH
import logger from "../../utils/logger.js";                          // ← TAMBAH

export class PrismaGroupDocumentSignerRepository extends GroupDocumentSignerRepository {
  constructor(prisma) {
    super();
    if (!prisma) throw CommonError.InternalServerError("Prisma Client required.");
    this.prisma = prisma;
  }

  /**
   * @description [M-3] List signer aktif per dokumen — untuk re-validation diff.
   *   Dipakai oleh `updateGroupDocumentSigners` agar diff dihitung dari state
   *   DB terkini, bukan snapshot dari findById awal yang bisa stale (mis. ada
   *   tab lain yang manipulasi signers concurrent).
   * @param {string} documentId
   * @returns {Promise<Array<{userId: string, status: string, user?: {name: string}}>>}
   */
  async findAllByDocumentId(documentId) {
    try {
      return await this.prisma.groupDocumentSigner.findMany({
        where: { documentId },
        select: {
          userId: true,
          status: true,
          user: { select: { id: true, name: true } },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil daftar signer dokumen: ${err.message}`);
    }
  }

  /**
   * Membuat daftar penanda tangan (Bulk Create).
   */
  async createSigners(documentId, userIds) {
    try {
      const data = userIds.map((userId) => ({
        documentId,
        userId,
        status: SignerStatus.PENDING, 
      }));

      const result = await this.prisma.groupDocumentSigner.createMany({
        data,
        skipDuplicates: true,
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal membuat daftar penanda tangan: ${err.message}`);
    }
  }

  /**
   * [DITAMBAHKAN] Mencari request tanda tangan spesifik user & dokumen yang masih PENDING.
   * Ini adalah fungsi yang error sebelumnya.
   */
  async findPendingByUserAndDoc(userId, documentId) {
    try {
      const result = await this.prisma.groupDocumentSigner.findFirst({
        where: {
          userId: userId,
          documentId: documentId,
          status: SignerStatus.PENDING,
        },
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal memvalidasi status tanda tangan: ${err.message}`);
    }
  }

  async findByUserAndDoc(userId, documentId) {
    try {
      return await this.prisma.groupDocumentSigner.findFirst({
        where: {
          userId,
          documentId,
        },
        include: {
          signatureGroup: {
            include: {
              signer: { select: { id: true, name: true, email: true } },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil status tanda tangan user: ${err.message}`);
    }
  }

  /**
   * Mencari dokumen yang PERLU ditandatangani oleh User tertentu (Untuk Dashboard).
   * [GP-2] Optimized: hanya select field yang dibutuhkan untuk list view.
   */
  async findPendingByUser(userId, limit = null) {
    try {
      const safeLimit = limit ? Math.max(1, Number(limit)) : null;
      const result = await this.prisma.groupDocumentSigner.findMany({
        where: {
          userId,
          status: SignerStatus.PENDING,
        },
        select: {
          id: true,
          status: true,
          createdAt: true,
          document: {
            select: {
              id: true,
              title: true,
              status: true,
              groupId: true,
              createdAt: true,
              updatedAt: true,
              group: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        ...(safeLimit ? { take: safeLimit } : {}),
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil task user: ${err.message}`);
    }
  }

  async updateStatusToSigned(documentId, userId, signatureGroupId) {
    try {
      const result = await this.prisma.groupDocumentSigner.updateMany({
        where: {
          documentId: documentId,
          userId: userId,
          status: SignerStatus.PENDING, 
        },
        data: {
          status: SignerStatus.SIGNED, 
          signatureGroupId: signatureGroupId,
        },
      });

      if (result.count === 0) {
       logger.warn(`[PrismaGroupDocumentSignerRepository.updateStatusToSigned] Gagal update status SIGNED. Mungkin user ${userId} tidak ada di list atau sudah SIGNED.`);
      }

      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal update status tanda tangan: ${err.message}`);
    }
  }

  /**
   * [BARU] Menghubungkan ID tanda tangan ke signer request (tahap draft).
   * [FIX #14] Hanya update signer yang masih PENDING agar tidak menggeser
   * signatureGroupId milik signer yang sudah SIGNED.
   */
  async updateSignatureId(documentId, userId, signatureGroupId) {
    try {
      return await this.prisma.groupDocumentSigner.updateMany({
        where: {
          documentId: documentId,
          userId: userId,
          status: SignerStatus.PENDING,
        },
        data: {
          signatureGroupId: signatureGroupId,
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghubungkan draft tanda tangan: ${err.message}`);
    }
  }

  /**
   * Menghitung berapa orang yang BELUM tanda tangan di dokumen ini.
   */
  async countPendingSigners(documentId) {
    try {
      const result = await this.prisma.groupDocumentSigner.count({
        where: {
          documentId,
          status: SignerStatus.PENDING, 
        },
      });
      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghitung pending signers: ${err.message}`);
    }
  }

  async deleteByDocumentId(documentId) {
    try {
      return await this.prisma.groupDocumentSigner.deleteMany({
        where: { documentId },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal membersihkan penanda tangan: ${err.message}`);
    }
  }

  /**
   * [BARU] Menghapus satu signer dari dokumen tertentu.
   * Digunakan saat Admin meng-uncheck user di menu Edit Signers.
   */
  async deleteSpecificSigner(documentId, userId) {
    try {
      return await this.prisma.groupDocumentSigner.deleteMany({
        where: {
          documentId: documentId,
          userId: userId,
          status: SignerStatus.PENDING,     // ← GANTI
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghapus signer: ${err.message}`);
    }
  }

  /**
   * [FIX #10] Mengganti daftar signer PENDING dalam satu transaksi atomik.
   *
   * Sebelumnya `groupDocumentService.updateGroupDocumentSigners` memanggil
   * `Promise.all(toRemove.map(deleteSpecificSigner))` lalu `createSigners(toAdd)`
   * secara terpisah — bila salah satu gagal di tengah jalan, signer berakhir
   * pada keadaan tidak konsisten (sebagian dihapus, sebagian belum / belum dibuat).
   *
   * Menggabungkan delete + create menjadi single `$transaction` + memakai
   * `deleteMany` dengan `userId: { in: ... }` jauh lebih aman dan efisien.
   *
   * @param {string} documentId
   * @param {string[]} userIdsToRemove - signer PENDING yang akan dihapus.
   * @param {string[]} userIdsToAdd - signer baru yang akan ditambahkan.
   * @returns {Promise<{ removed: number, added: number }>}
   */
  async replacePendingSigners(documentId, userIdsToRemove = [], userIdsToAdd = []) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        let removed = 0;
        let added = 0;

        if (userIdsToRemove.length > 0) {
          const result = await tx.groupDocumentSigner.deleteMany({
            where: {
              documentId,
              userId: { in: userIdsToRemove },
              status: SignerStatus.PENDING, // Safety: jangan pernah hapus signer SIGNED
            },
          });
          removed = result.count;
        }

        if (userIdsToAdd.length > 0) {
          const data = userIdsToAdd.map((userId) => ({
            documentId,
            userId,
            status: SignerStatus.PENDING, 
          }));
          const result = await tx.groupDocumentSigner.createMany({
            data,
            skipDuplicates: true,
          });
          added = result.count;
        }

        return { removed, added };
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengganti daftar penanda tangan: ${err.message}`);
    }
  }

  async resetSigners(documentId) {
    try {
      return await this.prisma.groupDocumentSigner.updateMany({
        where: { documentId: documentId },
        data: {
          status: SignerStatus.PENDING, 
          signatureGroupId: null, // Putuskan hubungan dengan tanda tangan lama
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mereset status signer: ${err.message}`);
    }
  }

  /**
   * [FIX #13] Tandai HANYA signer yang masih PENDING menjadi SIGNED.
   * Mencegah override status signer yang sudah valid (audit trail tetap akurat).
   * Catatan: dipakai untuk skenario "force complete" oleh admin.
   */
  async markAllAsSigned(documentId) {
    try {
      return await this.prisma.groupDocumentSigner.updateMany({
        where: {
          documentId: documentId,
          status: SignerStatus.PENDING,
        },
        data: { status: SignerStatus.SIGNED },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengunci signer: ${err.message}`);
    }
  }

  async deletePendingSignersByGroupAndUser(groupId, userId) {
    try {
      // Logic: Hapus row di GroupDocumentSigner JIKA:
      // 1. Usernya adalah user yang di-kick
      // 2. Statusnya masih 'PENDING'
      // 3. Dokumennya ada di dalam groupId yang dimaksud
      return await this.prisma.groupDocumentSigner.deleteMany({
        where: {
          userId: userId,
          status: SignerStatus.PENDING, 
          document: {
            groupId: groupId,
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal membersihkan status signer member: ${err.message}`);
    }
  }

  /**
   * Update status signer menjadi REJECTED beserta alasan penolakan.
   * Hanya bisa dilakukan jika status masih PENDING.
   * @param {string} documentId
   * @param {string} userId
   * @param {string|null} reason - Alasan penolakan (opsional)
   * @returns {Promise<{count: number}>}
   */
  async updateStatusToRejected(documentId, userId, reason = null) {
    try {
      const result = await this.prisma.groupDocumentSigner.updateMany({
        where: {
          documentId,
          userId,
          status: SignerStatus.PENDING, 
        },
        data: {
          status: SignerStatus.REJECTED, 
          rejectionReason: reason,
        },
      });

      if (result.count === 0) {
        logger.warn(`[PrismaGroupDocumentSignerRepository.updateStatusToRejected] Gagal reject. User ${userId} tidak ada di list atau sudah bukan PENDING.`);
      }

      return result;
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal update status penolakan: ${err.message}`);
    }
  }

  /**
   * Menghitung jumlah signer yang REJECTED di dokumen.
   * @param {string} documentId
   * @returns {Promise<number>}
   */
  async countRejectedSigners(documentId) {
    try {
      return await this.prisma.groupDocumentSigner.count({
        where: {
          documentId,
          status: SignerStatus.REJECTED, 
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghitung rejected signers: ${err.message}`);
    }
  }
}
