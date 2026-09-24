/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data PackageRepository.
 * Kontrak data access untuk entitas signing_packages, package_documents,
 * dan package_signatures. Semua method di sini WAJIB diimplementasi oleh
 * subclass (lihat PrismaPackageRepository).
 */
class PackageRepository {
  /**
   * Membuat signing_package baru + relasi PackageDocument ke docVersion
   * yang diberikan, dalam satu transaksi.
   *
   * @param {string} userId
   * @param {string} title
   * @param {string} label
   * @param {string[]} docVersionIds - Urutan menentukan `order` di PackageDocument.
   * @returns {Promise<object>} SigningPackage row.
   */
  async createPackageWithDocuments(userId, title, label, docVersionIds) {
    throw new Error("Metode createPackageWithDocuments belum diimplementasikan.");
  }

  /**
   * [H-4] Atomic finalize satu item paket di DB:
   *   1. Create DocumentVersion baru (signed).
   *   2. Update PackageDocument → arahkan ke versionId baru.
   *   3. Update Document → currentVersionId baru + status completed + signedFileUrl.
   *
   * Bila salah satu gagal, rollback semua. Caller bertanggung jawab cleanup
   * resource external (signatures yang sudah dibuat) di catch block-nya.
   *
   * @param {object} params
   * @param {string} params.packageId
   * @param {string} params.documentId
   * @param {string} params.oldVersionId
   * @param {string} [params.packageDocumentId] - PK PackageDocument. Bila
   *   disediakan (Phase 4 worker), di-update by primary key supaya satu
   *   row yang specific yang ter-update; tidak menyentuh PackageDocument
   *   lain milik versi sama yang mungkin sudah dimigrasi job paralel.
   * @param {object} params.newVersionData
   * @param {string} params.newVersionData.userId
   * @param {string} params.newVersionData.url
   * @param {string} params.newVersionData.hash
   * @param {string} [params.newVersionData.signedFileHash]
   * @param {string} [params.newVersionData.auditTrailUrl]
   * @param {string} [params.newVersionData.storageKey] - Key B2 (opsional).
   * @param {number} [params.newVersionData.fileSize] - Byte (opsional).
   * @param {number} [params.newVersionData.pageCount] - Jumlah halaman (opsional).
   * @param {string} params.signedFileUrl
   * @returns {Promise<{newVersionId: string}>}
   */
  async finalizePackageItemDb({ packageId, documentId, oldVersionId, packageDocumentId, newVersionData, signedFileUrl }) {
    throw new Error("Metode finalizePackageItemDb belum diimplementasikan.");
  }

  /**
   * Mengambil detail lengkap package berdasarkan ID, hanya jika dimiliki
   * oleh `userId` (guard BOLA/IDOR).
   *
   * @param {string} packageId
   * @param {string} userId
   * @returns {Promise<object>} Package row + documents + signatures + docVersion + document.
   * @throws {CommonError.NotFound} Jika package tidak ditemukan atau bukan milik user.
   */
  async findPackageById(packageId, userId) {
    throw new Error("Metode findPackageById belum diimplementasikan.");
  }

  /**
   * Update status package (draft/completed/partial_failure).
   *
   * @param {string} packageId
   * @param {string} status
   * @returns {Promise<object>} Updated signing_package row.
   */
  async updatePackageStatus(packageId, status) {
    throw new Error("Metode updatePackageStatus belum diimplementasikan.");
  }

  /**
   * @description Memindahkan relasi PackageDocument dari versi lama (Draft) ke versi baru (Signed).
   *
   * @deprecated Digantikan oleh `finalizePackageItemDb` yang atomic. Method
   *   ini hanya dipertahankan untuk backward compatibility dan akan dihapus
   *   pada cleanup berikutnya. Jangan dipakai untuk flow baru.
   *
   * @param {string} packageId
   * @param {string} oldVersionId
   * @param {string} newVersionId
   * @returns {Promise<{count: number}>} Jumlah record yang di-update (0 atau 1).
   */
  async updatePackageDocumentVersion(packageId, oldVersionId, newVersionId) {
    throw new Error("Metode updatePackageDocumentVersion belum diimplementasikan.");
  }

  /**
   * @description Menyimpan banyak signature sekaligus dengan JAMINAN urutan
   * hasil sesuai urutan input.
   *
   * Caller (PackageSigningJobUseCases & PackageSigningUseCases) melakukan
   * index-based mapping `createdSignatures[i].id` → urutan hasil WAJIB
   * identik dengan urutan input. Implementasi tidak boleh memakai bulk
   * insert yang urutannya tidak dijamin (mis. Prisma `createManyAndReturn`).
   *
   * @param {object[]} signaturesData
   * @returns {Promise<object[]>} Array of created signatures dengan urutan
   *   **dijamin identik** dengan `signaturesData`.
   */
  async createPackageSignatures(signaturesData) {
    throw new Error("Metode createPackageSignatures belum diimplementasikan.");
  }

  /**
   * Mengambil signature + relasi ke Signer dan Dokumen.
   * @param {string} signatureId
   * @returns {Promise<object|null>}
   */
  async findPackageSignatureById(signatureId) {
    throw new Error("Metode findPackageSignatureById belum diimplementasikan.");
  }

  /**
   * Menghapus signatures berdasarkan ID (untuk rollback).
   *
   * @param {string[]} signatureIds
   * @returns {Promise<{count: number}>}
   * @throws {CommonError.DatabaseError} Jika operasi delete gagal.
   */
  async deleteSignaturesByIds(signatureIds) {
    throw new Error("Metode deleteSignaturesByIds belum diimplementasikan.");
  }

  /**
   * Fetch semua package milik user dengan server-side pagination.
   *
   * @param {string} userId
   * @param {object} options - { page, limit, status, search }
   * @returns {Promise<{data: object[], meta: {total, page, limit, totalPages}}>}
   */
  async findAllPackages(userId, { page = 1, limit = 5, status = null, search = null } = {}) {
    throw new Error("Metode findAllPackages belum diimplementasikan.");
  }

  /**
   * Update data signature paket (misal: accessCode, retryCount, status).
   *
   * @param {string} signatureId
   * @param {object} data
   * @returns {Promise<object>} Updated signature row.
   */
  async updateSignature(signatureId, data) {
    throw new Error("Metode updateSignature belum diimplementasikan.");
  }

  /**
   * Update data metadata Paket (Title/Label).
   *
   * @param {string} packageId
   * @param {{title?: string, label?: string}} data
   * @returns {Promise<object>} Updated signing_package row.
   */
  async updatePackage(packageId, data) {
    throw new Error("Metode updatePackage belum diimplementasikan.");
  }

  /**
   * Soft-delete package (via softDeleteMiddleware Prisma).
   *
   * NOTE: `prisma.signingPackage.delete` akan di-intercept menjadi UPDATE
   * `deletedAt`. Untuk hard-delete, gunakan `hardDeletePackage`.
   *
   * @param {string} packageId
   * @returns {Promise<object>}
   */
  async deletePackage(packageId) {
    throw new Error("Metode deletePackage belum diimplementasikan.");
  }

  /**
   * Restore paket dari trash + restore dokumen-dokumen PackageItem yang
   * direferensikan oleh PackageDocument paket ini.
   *
   * @param {string} packageId
   * @returns {Promise<object|null>} Package yang di-restore, atau null jika tidak ada.
   */
  async restorePackage(packageId) {
    throw new Error("Metode restorePackage belum diimplementasikan.");
  }

  /**
   * Cari paket di trash berdasarkan ID, hanya jika dimiliki oleh `userId`
   * (guard BOLA/IDOR — konsisten dengan `findPackageById`).
   * Bypass auto-filter dengan filter eksplisit `deletedAt: { not: null }`.
   * Include relasi documents untuk keperluan hard delete atau restore.
   *
   * @param {string} packageId
   * @param {string} userId - Pemilik paket yang valid.
   * @returns {Promise<object|null>} Package row atau null jika tidak ditemukan / bukan milik user.
   */
  async findDeletedPackageById(packageId, userId) {
    throw new Error("Metode findDeletedPackageById belum diimplementasikan.");
  }

  /**
   * List paket di trash dengan paginasi.
   *
   * @param {{page?: number, limit?: number, userId?: string|null}} options
   * @returns {Promise<{data: object[], meta: {total, page, limit, totalPages}}>}
   */
  async findDeletedPackages({ page = 1, limit = 10, userId = null } = {}) {
    throw new Error("Metode findDeletedPackages belum diimplementasikan.");
  }

  /**
   * Hard delete paket dari DB (bypass soft delete extension).
   * Hanya untuk cron cleanup / super admin. Cascade akan menghapus
   * PackageDocument & PackageSignature otomatis (lihat schema).
   *
   * @param {string} packageId
   * @returns {Promise<{count: number}>}
   */
  async hardDeletePackage(packageId) {
    throw new Error("Metode hardDeletePackage belum diimplementasikan.");
  }
}

export default PackageRepository;