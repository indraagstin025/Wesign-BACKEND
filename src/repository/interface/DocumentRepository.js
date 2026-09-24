/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data DocumentRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class DocumentRepository {
  /**
     * @description Membuat Dokumen baru beserta Versi pertamanya dalam satu transaksi.
     *   [FIX #43] Cek duplikasi hash & judul dilakukan DI DALAM transaksi (bukan
     *   hanya di service). Pre-check di service tetap dipertahankan sebagai
     *   fast-path/UX, namun pengecekan transactional di sini memutus race window
     *   antara cek dengan create.
     * @param {string} userId - ID pemilik.
     * @param {string} title - Judul dokumen.
     * @param {string} url - URL file untuk versi pertama.
     * @param {string} hash - Hash file untuk versi pertama
     * @returns {Promise<object>} Objek dokumen yang baru dibuat, termasuk data versi pertamanya.
     * @throws {DocumentError} `AlreadyExists` bila hash sudah ada di dokumen personal user;
     *   `DuplicateTitle` bila judul sudah dipakai user.
     */
  async createWithFirstVersion(userId, title, url, hash, type = "General") {
    throw new Error("Metode createWithFirstVersion belum diimplementasikan.");
  }

  /**
     * @description Mengambil semua dokumen milik user, beserta detail versi terkininya DAN tanda tangannya (dengan paginasi).
     *   [FIX #34] try/catch wrapper konsisten dengan repo lain.
     */
  async findAllByUserId(userId, search = "", page = 1, limit = 10, status = "") {
    throw new Error("Metode findAllByUserId belum diimplementasikan.");
  }

  /**
     * @description Mengambil satu dokumen lengkap dengan relasi yang dibutuhkan
     *   layer service untuk autorisasi (_verifyAccess) dan rendering UI.
     *
     *   [FIX #31, #45] Otorisasi DIPINDAH ke service layer (`DocumentAccessGuard._verifyAccess`).
     *   Repo dulunya melakukan auth check dan mengembalikan `null` baik untuk
     *   "tidak ditemukan" maupun "tidak berwenang" — ambigu untuk caller. Sekarang:
     *     - return `doc` bila record ada (terlepas dari otorisasi)
     *     - return `null` HANYA bila record tidak ada
     *
     *   Caller WAJIB memanggil `_verifyAccess(doc, userId)` setelah ini bila
     *   resource bersifat user-scoped.
     *
     *   [FIX #38] `console.log` debug AuthDebug dihapus (sudah pindah ke service).
     *   [FIX #34] try/catch wrapper konsisten dengan repo lain.
     *
     *   `userId` masih dipakai untuk memfilter relasi yang user-scoped (members,
     *   signaturesPersonal, packages.signatures) supaya payload tidak membocorkan
     *   data signer/member lain ke caller.
     *
     * @param {string} documentId
     * @param {string} userId - Hanya dipakai untuk filter relasi (lihat include di bawah).
     * @returns {Promise<object|null>}
     */
  async findById(documentId, userId) {
    throw new Error("Metode findById belum diimplementasikan.");
  }

  /**
     * @description Membuat Dokumen Grup + Versi + Daftar Penanda Tangan (Transaction).
     * Ini adalah inti inisialisasi Group Signing. Status otomatis jadi PENDING jika ada signer.
     *
     * [FIX SECURITY-L10] Cek duplikasi hash & judul dilakukan DI DALAM transaksi
     * (race-safe). Pre-check di service layer (`groupDocumentService.createGroupDocument`)
     * tetap dipertahankan sebagai fast-path/UX, namun pengecekan transactional di
     * sini memutus race window antara cek dengan create — sama dengan pattern
     * `createWithFirstVersion` (FIX #43).
     */
  async createGroupDocument(userId, groupId, title, url, hash, signerUserIds) {
    throw new Error("Metode createGroupDocument belum diimplementasikan.");
  }

  /**
     * @description [SYSTEM-MUTABLE] Memperbarui data pada tabel Dokumen.
     *
     * ⚠️ [H-9] Method ini menerima field system-internal (`groupId`,
     *   `currentVersionId`, `signedFileUrl`, `status`) dan **HANYA** boleh
     *   dipanggil dari service internal yang trusted (sudah validasi authz
     *   sebelum panggil). JANGAN pernah pass `req.body` langsung ke method
     *   ini — itu mass-assignment vulnerability.
     *
     *   Untuk flow user-controlled (mis. user edit judul), gunakan
     *   `updateMetadata(id, {title, type})` yang restrictive.
     *
      * Field yang diizinkan: title, type, status, signedFileUrl, groupId,
      * currentVersionId.
      * @param {string} documentId
      * @param {object} dataToUpdate
      * @param {object} [options={}]
      */
  async update(documentId, dataToUpdate, options = {}) {
    throw new Error("Metode update belum diimplementasikan.");
  }

  /**
   * Menjalankan aksi di dalam Prisma database transaction.
   * @param {Function} action
   * @returns {Promise<*>}
   */
  async withTransaction(action) {
    throw new Error("Metode withTransaction belum diimplementasikan.");
  }

  /**
     * @description [USER-MUTABLE] Update field metadata yang boleh diubah user.
     *
     * [H-9] Wrapper restrictive untuk `update()` yang HANYA menerima `title`
     * dan `type`. Defense-in-depth terhadap mass-assignment — bila controller
     * lupa whitelist `req.body`, method ini akan tetap reject field selain
     * `title`/`type` (silent ignore + warn ke log).
     *
     * Pakai method ini untuk flow user-controlled (mis. user edit judul/tipe).
     * Untuk update internal (status, currentVersionId, groupId), pakai `update()`.
     *
     * @param {string} documentId
     * @param {{title?: string, type?: string}} fields
     */
  async updateMetadata(documentId, fields = {}) {
    throw new Error("Metode updateMetadata belum diimplementasikan.");
  }

  /**
     * @description [H-3] Atomic rollback dokumen ke versi target. Semua DB ops
     *   (update document.currentVersionId + status + signedFileUrl, delete
     *   signaturePersonal pada versi-versi yang akan dihapus, deleteMany versi)
     *   dalam satu transaksi.
     *
     *   File fisik TIDAK dihapus di sini — return list URL agar caller (service)
     *   bisa hapus file fisik DI LUAR tx setelah commit sukses. Ini mencegah
     *   inkonsistensi: file hilang tapi DB rollback (orphan reference).
     *
     * @param {string} documentId
     * @param {{targetVersionId: string, removedVersionIds: string[]}} params
     * @returns {Promise<{updatedDoc: object, removedFileUrls: string[]}>}
     */
  async rollbackToVersion(documentId, { targetVersionId, removedVersionIds }) {
    throw new Error("Metode rollbackToVersion belum diimplementasikan.");
  }

  async findPersonalByTitle(userId, title, { excludeDocumentId = null } = {}) {
    throw new Error("Metode findPersonalByTitle belum diimplementasikan.");
  }

  async findGroupByTitle(groupId, title, { excludeDocumentId = null } = {}) {
    throw new Error("Metode findGroupByTitle belum diimplementasikan.");
  }

  async findGroupDocumentById(documentId, groupId, { include = null } = {}) {
    throw new Error("Metode findGroupDocumentById belum diimplementasikan.");
  }

  /**
     * [BARU] Mencari dokumen hanya berdasarkan ID tanpa cek kepemilikan.
     * Digunakan oleh Service untuk validasi delete manual.
     */
  async findByIdSimple(documentId) {
    throw new Error("Metode findByIdSimple belum diimplementasikan.");
  }

  async countByGroupId(groupId) {
    throw new Error("Metode countByGroupId belum diimplementasikan.");
  }

  /**
     * @description Menghapus dokumen berdasarkan ID.
     *
     * [FIX #39] Sebelumnya pakai `deleteMany({ where: { id } })` di PK unique
     * dengan alasan "agar tidak throw P2025". `deleteMany` di kolom unique adalah
     * pemanfaatan API yang salah (lebih lambat, tidak idiomatik) dan menutupi
     * sinyal yang valid. Sekarang pakai `delete` + tangkap P2025 secara eksplisit.
     *
     * @param {string} documentId
     * @returns {Promise<{count: number}>} `count: 1` bila berhasil, `count: 0`
     *   bila record tidak ditemukan (idempotent — caller boleh percaya delete sukses).
     */
  async deleteById(documentId) {
    throw new Error("Metode deleteById belum diimplementasikan.");
  }

  /**
     * Restore dokumen yang sudah di-soft-delete.
     * @param {string} documentId
     * @returns {Promise<object>} Dokumen yang di-restore
     */
  async restore(documentId) {
    throw new Error("Metode restore belum diimplementasikan.");
  }

  /**
     * Cari satu dokumen yang sudah di-soft-delete berdasarkan ID.
     * Bypass auto-filter deletedAt.
     */
  async findDeletedById(documentId) {
    throw new Error("Metode findDeletedById belum diimplementasikan.");
  }

  /**
     * Hard delete — hapus permanen dari DB (bypass soft delete middleware).
     * Hanya untuk cron cleanup atau super admin.
     * @param {string} documentId
     */
  async hardDelete(documentId) {
    throw new Error("Metode hardDelete belum diimplementasikan.");
  }

  /**
     * Cari dokumen yang sudah di-soft-delete.
     *
     * @param {object} options
     * @param {number} [options.page=1]
     * @param {number} [options.limit=10]
     * @param {string|null} [options.userId=null] - Bila diisi, hanya dokumen milik user.
     * @param {'all'|'personal'|'group'} [options.scope='all'] - 'personal' = hanya dokumen
     *   yang juga muncul di Brankas Dokumen reguler (filter `groupId: null` &
     *   `type: { not: PackageItem }`). 'group' = hanya dokumen milik grup tertentu
     *   (wajib sertakan `groupId`). 'all' = tidak filter (untuk admin trash).
     * @param {number|null} [options.groupId=null] - Wajib bila scope = 'group'.
     */
  async findDeleted({ page = 1, limit = 10, userId = null, scope = "all", groupId = null } = {}) {
    throw new Error("Metode findDeleted belum diimplementasikan.");
  }

}

export default DocumentRepository;
