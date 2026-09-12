/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data VersionRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class VersionRepository {
  async create(data) {
    throw new Error("Metode create belum diimplementasikan.");
  }

  /**
     * Cek duplikasi hash HANYA di dokumen personal (bukan PackageItem/Group).
     * Ini memungkinkan file yang sama diupload ke personal, package, dan group secara independen.
     */
  async findByUserAndHash(userId, hash) {
    throw new Error("Metode findByUserAndHash belum diimplementasikan.");
  }

  async findGroupByHash(groupId, hash, { excludeDocumentId = null } = {}) {
    throw new Error("Metode findGroupByHash belum diimplementasikan.");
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
    throw new Error("Metode findForPdfGeneration belum diimplementasikan.");
  }

  async findById(versionId) {
    throw new Error("Metode findById belum diimplementasikan.");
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
    throw new Error("Metode findMetadataById belum diimplementasikan.");
  }

  async findByIdSimple(versionId) {
    throw new Error("Metode findByIdSimple belum diimplementasikan.");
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
    throw new Error("Metode findBySignedFileHash belum diimplementasikan.");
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
    throw new Error("Metode findHistoryByDocumentId belum diimplementasikan.");
  }

  async findAllByDocumentId(documentId) {
    throw new Error("Metode findAllByDocumentId belum diimplementasikan.");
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
    throw new Error("Metode findRollbackCandidatesByDocumentId belum diimplementasikan.");
  }

  async findAllIdsByDocumentId(documentId) {
    throw new Error("Metode findAllIdsByDocumentId belum diimplementasikan.");
  }

  /**
     * Mengambil HANYA field URL dari semua versi dokumen.
     * Sangat optimal untuk keperluan penghapusan massal file fisik.
     * @param {string} documentId 
     * @returns {Promise<Array<{url: string}>>}
     */
  async findStorageUrlsByDocumentId(documentId) {
    throw new Error("Metode findStorageUrlsByDocumentId belum diimplementasikan.");
  }

  async findUrlsByDocumentId(documentId) {
    throw new Error("Metode findUrlsByDocumentId belum diimplementasikan.");
  }

  async update(versionId, data) {
    throw new Error("Metode update belum diimplementasikan.");
  }

  async countByDocumentId(documentId) {
    throw new Error("Metode countByDocumentId belum diimplementasikan.");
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
    throw new Error("Metode deleteById belum diimplementasikan.");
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
    throw new Error("Metode deleteManyByIds belum diimplementasikan.");
  }

}

export default VersionRepository;
