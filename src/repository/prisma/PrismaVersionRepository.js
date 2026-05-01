import { VersionRepository } from "../interface/VersionRepository.js";
import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";

/**
 * @description Implementasi Repository untuk model 'DocumentVersion' menggunakan Prisma.
 */
export class PrismaVersionRepository extends VersionRepository {
  constructor(prisma) {
    super();
    if (!prisma) throw CommonError.InternalServerError("Prisma client tidak ditemukan.");
    this.prisma = prisma;
  }

  async create(data) {
    try {
      return await this.prisma.documentVersion.create({
        data: {
          documentId: data.documentId,
          userId: data.userId,
          url: data.url,
          hash: data.hash,
          signedFileHash: data.signedFileHash || null,
        },
      });
    } catch (err) {
      // [FIX #32] Sebelumnya: catch P2002 -> findFirst -> return existing diam-diam.
      // Itu menyembunyikan bug race / replay: caller mengira berhasil membuat versi
      // baru, padahal mendapat versi lama. Sekarang lempar error eksplisit
      // (`DOCUMENT_VERSION_ALREADY_EXISTS`, 409) supaya caller bisa mengambil
      // keputusan yang benar (re-fetch / surface ke user / abort transaksi).
      if (err.code === "P2002") {
        throw DocumentError.DuplicateVersion(data.documentId, data.hash);
      }
      throw CommonError.DatabaseError(`Gagal membuat versi baru: ${err.message}`);
    }
  }

  /**
   * Cek duplikasi hash HANYA di dokumen personal (bukan PackageItem/Group).
   * Ini memungkinkan file yang sama diupload ke personal, package, dan group secara independen.
   */
  async findByUserAndHash(userId, hash) {
    try {
      return await this.prisma.documentVersion.findFirst({
        where: {
          hash: hash,
          document: {
            userId: userId,
            groupId: null,              // Bukan dokumen grup
            type: { not: "PackageItem" }, // Bukan dokumen dalam paket
          },
        },
        include: { document: true },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengecek duplikasi versi: ${err.message}`);
    }
  }

  /**
   * Mencari satu versi dokumen berdasarkan kriteria kustom.
   * Digunakan oleh GroupDocumentService untuk cek duplikasi hash per grup.
   * @param {object} query - Objek query Prisma findFirst (misal: { where: { ... } }).
   * @returns {Promise<object|null>}
   */
  async findFirst(query) {
    try {
      return await this.prisma.documentVersion.findFirst(query);
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari versi dokumen: ${err.message}`);
    }
  }

  /**
   * @description Mengambil satu versi dokumen lengkap dengan relasi yang
   * dibutuhkan flow signing/PDF generation.
   *
   * [FIX #36] Sebelumnya method ini melempar `CommonError.NotFound` saat
   * record tidak ada — inkonsisten dengan konvensi `findById` (nullable)
   * di repo lain (`PrismaDocumentRepository.findById`,
   * `PrismaDocumentRepository.findByIdSimple`, dll). Caller tidak bisa
   * membedakan "tidak ada" dari "DB error" tanpa parsing pesan/code.
   * Sekarang: return `null` bila tidak ada; caller WAJIB cek `if (!version)`
   * dan melempar error domain yang sesuai (`DocumentError.InvalidVersion` /
   * `SignatureError.NotFound`). Semua caller existing sudah memiliki guard
   * `if (!version)` di atas, jadi perubahan ini back-compatible.
   *
   * Catatan #40: include masih cukup berat (signaturesPersonal, signaturesGroup,
   * packages) karena dibutuhkan oleh `signatureService.signDocument` dan
   * `pdfService.generateSignedPdf`. Untuk kebutuhan light-fetch, gunakan
   * `findByIdSimple` di bawah.
   */
  async findById(versionId) {
    try {
      return await this.prisma.documentVersion.findUnique({
        where: { id: versionId },
        include: {
          document: true,
          signaturesPersonal: {
            include: { signer: { select: { id: true, name: true, email: true } } },
          },
          signaturesGroup: {
            include: { signer: { select: { id: true, name: true, email: true } } },
          },
          packages: {
            include: {
              signatures: {
                include: { signer: { select: { id: true, name: true, email: true } } },
              },
              package: { select: { status: true, title: true } },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil versi dokumen: ${err.message}`);
    }
  }

  /**
   * @description [FIX #40] Variant light dari `findById` — hanya field dasar
   * (tanpa relasi signaturesPersonal/signaturesGroup/packages). Cocok untuk
   * caller yang hanya butuh metadata versi (mis. `documentService.deleteVersion`,
   * `getVersionFileUrl`, `getDocumentFilePath`). Mengurangi over-fetch.
   *
   * @param {string} versionId
   * @returns {Promise<{id: string, documentId: string, url: string, hash: string, createdAt: Date}|null>}
   */
  async findByIdSimple(versionId) {
    try {
      return await this.prisma.documentVersion.findUnique({
        where: { id: versionId },
        select: {
          id: true,
          documentId: true,
          userId: true,
          url: true,
          hash: true,
          signedFileHash: true,
          createdAt: true,
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil versi dokumen (simple): ${err.message}`);
    }
  }

  async findAllByDocumentId(documentId) {
    try {
      return await this.prisma.documentVersion.findMany({
        where: { documentId },
        orderBy: { createdAt: "desc" },
        include: {
          document: true,
          signaturesPersonal: { include: { signer: { select: { id: true, name: true, email: true } } } },
          signaturesGroup: { include: { signer: { select: { id: true, name: true, email: true } } } },
          packages: {
            include: {
              signatures: { include: { signer: { select: { id: true, name: true, email: true } } } },
              package: { select: { status: true, title: true } },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil semua versi dokumen: ${err.message}`);
    }
  }

  /**
   * @description [FIX #40] Variant light dari `findAllByDocumentId` \u2014 hanya
   * `id`, `url`, `createdAt`. Dipakai oleh flow rollback (`useOldVersion`,
   * `rollbackGroupDocument`) yang hanya butuh meta versi untuk mengurutkan
   * berdasarkan tanggal + menghapus file fisik. Mengurangi over-fetch
   * signaturesPersonal/signaturesGroup/packages untuk skenario ini.
   *
   * @param {string} documentId
   * @returns {Promise<Array<{id: string, url: string, createdAt: Date}>>}
   */
  async findAllIdsByDocumentId(documentId) {
    try {
      return await this.prisma.documentVersion.findMany({
        where: { documentId },
        orderBy: { createdAt: "asc" }, // ascending agar V1 selalu di index 0
        select: {
          id: true,
          url: true,
          createdAt: true,
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil ID versi dokumen: ${err.message}`);
    }
  }

  /**
   * Mengambil HANYA field URL dari semua versi dokumen.
   * Sangat optimal untuk keperluan penghapusan massal file fisik.
   * @param {string} documentId 
   * @returns {Promise<Array<{url: string}>>}
   */
  async findUrlsByDocumentId(documentId) {
    try {
      return await this.prisma.documentVersion.findMany({
        where: { documentId },
        select: { url: true },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil URL versi dokumen: ${err.message}`);
    }
  }

  async update(versionId, data) {
    try {
      return await this.prisma.documentVersion.update({
        where: { id: versionId },
        data,
      });
    } catch (err) {
      if (err.code === "P2025") throw CommonError.NotFound("Versi dokumen yang ingin diperbarui tidak ditemukan.");
      throw CommonError.DatabaseError(`Gagal memperbarui versi dokumen: ${err.message}`);
    }
  }

  async countByDocumentId(documentId) {
    try {
      return await this.prisma.documentVersion.count({
        where: { documentId: documentId },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghitung versi dokumen: ${err.message}`);
    }
  }

  /**
   * Menghapus satu versi dokumen.
   *
   * [FIX #33, #47] Aturan bisnis ("tidak boleh hapus versi terakhir / aktif")
   * sudah dipindah ke `documentService.deleteVersion` (tanggung jawab tunggal
   * di service). Repository hanya bertanggung jawab terhadap operasi DB level
   * (delete + handle P2025). Tidak ada lagi N+1 (findUnique + count + delete)
   * yang sebelumnya ada di repo.
   */
  async deleteById(versionId) {
    try {
      return await this.prisma.documentVersion.delete({
        where: { id: versionId },
      });
    } catch (err) {
      // P2025 = "Record to delete does not exist."
      if (err?.code === "P2025") {
        throw CommonError.NotFound("Versi dokumen tidak ditemukan.");
      }
      throw CommonError.DatabaseError(`Gagal menghapus versi dokumen: ${err.message}`);
    }
  }

  /**
   * @description [FIX #37] Menghapus banyak versi dalam satu round-trip DB.
   * Sebelumnya `useOldVersion` & `rollbackGroupDocument` looping `deleteById`
   * sequential — N round-trip + N transaksi terpisah. Sekarang satu `deleteMany`.
   *
   * @param {string[]} versionIds - Array ID versi yang akan dihapus.
   * @returns {Promise<{count: number}>} Jumlah baris yang dihapus.
   */
  async deleteManyByIds(versionIds) {
    if (!Array.isArray(versionIds) || versionIds.length === 0) {
      return { count: 0 };
    }
    try {
      return await this.prisma.documentVersion.deleteMany({
        where: { id: { in: versionIds } },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghapus banyak versi dokumen: ${err.message}`);
    }
  }
}
