import VersionRepository from "../interface/VersionRepository.js";
import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import {
  DocumentScope,
  scopeToWhere,
} from "../../domain/DocumentScope.js";
import { assertUuid } from "../../utils/validationUtils.js";

/**
 * @description Implementasi Repository untuk model 'DocumentVersion' menggunakan Prisma.
 */
export class PrismaVersionRepository extends VersionRepository {
  constructor(prisma) {
    super();
    if (!prisma) throw CommonError.InternalServerError("Prisma client tidak ditemukan.");
    this.prisma = prisma;
  }

  /**
   * [FASE-4] Row lock helper — mencegah race condition saat dua request
   * concurrent membaca versionNumber terakhir lalu keduanya menghasilkan
   * nextVersionNumber yang sama dan salah satunya kena P2002.
   *
   * Pola: SELECT ... FOR UPDATE mengunci row dokumen selama durasi transaksi,
   * memaksa request kedua menunggu sampai transaksi pertama selesai (commit/rollback).
   * Konsisten dengan `_lockDocument()` di PrismaGroupDocumentWorkflowRepository.
   *
   * @param {import("@prisma/client").PrismaClient} tx - Prisma transaction client
   * @param {string} documentId
   */
async _lockDocument(tx, documentId) {
    // N-12: validasi UUID lebih awal agar error jelas & tidak sampai ke Postgres
    assertUuid(documentId, "documentId");
    await tx.$queryRaw`SELECT id FROM "public"."documents" WHERE id = ${documentId}::uuid FOR UPDATE`;
  }

  async create(data, options = {}) {
    const execute = async (tx) => {
      // [FASE-4] Kunci row dokumen sebelum baca versionNumber terakhir.
      // Mencegah race condition: dua request parallel tidak bisa keduanya
      // baca lastVersion = N dan keduanya mencoba insert versionNumber = N+1.
      await this._lockDocument(tx, data.documentId);

      const document = await tx.document.findUnique({
        where: { id: data.documentId },
        select: {
          userId: true,
          groupId: true,
          type: true,
        },
      });
      if (!document) {
        throw DocumentError.NotFound(data.documentId);
      }

      // Hitung versionNumber berikutnya secara deterministik (di dalam lock)
      let nextVersionNumber = data.versionNumber;
      if (!nextVersionNumber) {
        const lastVersion = await tx.documentVersion.findFirst({
          where: { documentId: data.documentId },
          orderBy: { versionNumber: "desc" },
          select: { versionNumber: true },
        });
        nextVersionNumber = (lastVersion?.versionNumber || 0) + 1;
      }

      return await tx.documentVersion.create({
        data: {
          documentId: data.documentId,
          versionNumber: nextVersionNumber,
          userId: data.userId,
          url: data.url,
          storageKey: data.storageKey || null,
          hash: data.hash,
          fileSize: data.fileSize || null,
          pageCount: data.pageCount || null,
          signedFileHash: data.signedFileHash || null,
          auditTrailUrl: data.auditTrailUrl || null,
          description: data.description || null,
        },
      });
    };

    try {
      if (options?.transaction || options?.tx) {
        return await execute(options.transaction || options.tx);
      }
      return await this.prisma.$transaction(execute);
    } catch (err) {
      if (err.code === "P2002") {
        this._throwDomainDuplicateError(err, data);
      }
      if (err instanceof DocumentError) throw err;
      throw CommonError.DatabaseError(`Gagal membuat versi baru: ${err.message}`);
    }
  }

  _throwDomainDuplicateError(err, data) {
    const target = Array.isArray(err.meta?.target)
      ? err.meta.target.join(",")
      : String(err.meta?.target || err.message || "");

    if (
      target.includes("document_versions_personal_hash_unique") ||
      target.includes("document_versions_group_hash_unique") ||
      target.includes("scope_user_id") ||
      target.includes("scope_group_id")
    ) {
      throw DocumentError.AlreadyExists();
    }

    throw DocumentError.DuplicateVersion(data.documentId, data.hash);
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
          document: scopeToWhere(DocumentScope.personal(userId)),
        },
        include: { document: true },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengecek duplikasi versi: ${err.message}`);
    }
  }

  async findGroupByHash(groupId, hash, { excludeDocumentId = null } = {}) {
    try {
      return await this.prisma.documentVersion.findFirst({
        where: {
          hash,
          document: {
            ...scopeToWhere(DocumentScope.group(groupId)),
            ...(excludeDocumentId ? { NOT: { id: excludeDocumentId } } : {}),
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari versi dokumen grup berdasarkan hash: ${err.message}`);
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
  /**
   * @description [M-11] Light variant findById khusus pdfService.generateSignedPdf.
   *   Hanya select field yang dibutuhkan (`url`, `hash`, `userId`, `documentId`,
   *   `document.id`, `document.title`) — tanpa heavy include `signaturesPersonal`,
   *   `signaturesGroup`, `packages.signatures` yang dipakai `findById`.
   *
   *   Untuk dokumen dengan banyak signature, payload bisa puluhan KB tidak
   *   terpakai. Variant ini bisa kurangi DB JOIN signifikan saat finalisasi.
   *
   * @param {string} versionId
   * @returns {Promise<{id, documentId, userId, url, hash, document: {id, title}}|null>}
   */
  async findForPdfGeneration(versionId) {
    try {
      return await this.prisma.documentVersion.findUnique({
        where: { id: versionId },
        select: {
          id: true,
          documentId: true,
          versionNumber: true,
          userId: true,
          url: true,
          storageKey: true,
          hash: true,
          document: {
            select: { id: true, title: true },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil versi dokumen untuk PDF generation: ${err.message}`);
    }
  }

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
  async findMetadataById(versionId) {
    try {
      return await this.prisma.documentVersion.findUnique({
        where: { id: versionId },
        select: {
          id: true,
          documentId: true,
          versionNumber: true,
          userId: true,
          url: true,
          storageKey: true,
          hash: true,
          fileSize: true,
          pageCount: true,
          signedFileHash: true,
          auditTrailUrl: true,
          createdAt: true,
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil versi dokumen (simple): ${err.message}`);
    }
  }

  async findByIdSimple(versionId) {
    return this.findMetadataById(versionId);
  }

  /**
   * @description [Phase 4] Cari DocumentVersion berdasarkan `signedFileHash`.
   *   Dipakai oleh `signingOutcomeHandlers` untuk idempotent guard saat
   *   retry job: jika hash sudah pernah jadi version (DB commit sukses,
   *   tapi `markCompleted` job-row gagal di run sebelumnya), reuse alih-alih
   *   create baru (yang akan kena unique violation `signedFileHash`).
   *
   *   `signedFileHash` di schema sudah `@unique`, jadi findFirst aman.
   *
   * @param {string|null|undefined} signedFileHash
   * @returns {Promise<{id: string, documentId: string, url: string, signedFileHash: string|null}|null>}
   */
  async findBySignedFileHash(signedFileHash) {
    if (!signedFileHash) return null;
    try {
      return await this.prisma.documentVersion.findFirst({
        where: { signedFileHash },
        select: {
          id: true,
          documentId: true,
          userId: true,
          url: true,
          signedFileHash: true,
          auditTrailUrl: true,
          createdAt: true,
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(
        `Gagal mengambil versi by signedFileHash: ${err.message}`,
      );
    }
  }

  /**
   * [QP-6] Light variant untuk history view — hanya metadata per versi.
   * Dipakai oleh `getDocumentHistory`. User hanya butuh list versi (tanggal,
   * nomor, siapa upload). Tidak perlu fetch signatures/packages per versi.
   *
   * Sebelumnya `findAllByDocumentId` di-pakai untuk history tapi include
   * semua relasi (signaturesPersonal, signaturesGroup, packages) — over-fetch
   * untuk 10 versi × 5 signatures = 50+ rows JOIN yang tidak perlu.
   *
   * @param {string} documentId
   * @returns {Promise<Array<{id, createdAt, url, hash, userId, signedFileHash}>>}
   */
  async findHistoryByDocumentId(documentId) {
    try {
      return await this.prisma.documentVersion.findMany({
        where: { documentId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          createdAt: true,
          url: true,
          hash: true,
          userId: true,
          signedFileHash: true,
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil history versi dokumen: ${err.message}`);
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
  async findRollbackCandidatesByDocumentId(documentId) {
    try {
      return await this.prisma.documentVersion.findMany({
        where: { documentId },
        orderBy: { createdAt: "asc" },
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

  async findAllIdsByDocumentId(documentId) {
    return this.findRollbackCandidatesByDocumentId(documentId);
  }

  /**
   * Mengambil HANYA field URL dari semua versi dokumen.
   * Sangat optimal untuk keperluan penghapusan massal file fisik.
   * @param {string} documentId 
   * @returns {Promise<Array<{url: string}>>}
   */
  async findStorageUrlsByDocumentId(documentId) {
    try {
      return await this.prisma.documentVersion.findMany({
        where: { documentId },
        select: { url: true },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil URL versi dokumen: ${err.message}`);
    }
  }

  async findUrlsByDocumentId(documentId) {
    return this.findStorageUrlsByDocumentId(documentId);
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
      if (err?.code === "P2025") {
        throw CommonError.NotFound("Versi dokumen tidak ditemukan.");
      }
      // [FASE-4] P2003: versi masih direferensikan FK (mis. PackageDocument.docVersionId)
      if (err?.code === "P2003") {
        throw CommonError.Conflict("Versi dokumen masih direferensikan oleh paket aktif. Hapus atau selesaikan paket terlebih dahulu.");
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

export default PrismaVersionRepository;
