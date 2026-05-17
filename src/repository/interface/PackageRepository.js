// File: repository/interface/PackageRepository.js

/**
 * @description Interface (kontrak) abstrak untuk Package Repository.
 * Mendefinisikan metode apa saja yang HARUS ada di implementasi
 * (seperti PrismaPackageRepository).
 */
export class PackageRepository {
  constructor() {
    if (this.constructor === PackageRepository) {
      throw new Error("Class abstrak tidak bisa di-instansiasi secara langsung.");
    }
  }

  /**
   * @description Membuat 'SigningPackage' baru dan 'PackageDocument' terkait.
   * @param {string} userId - ID pemilik paket.
   * @param {string} title - Judul paket.
   * @param {string[]} docVersionIds - Array dari ID Versi Dokumen.
   * @returns {Promise<object>} Objek SigningPackage yang baru dibuat.
   */
  async createPackageWithDocuments(userId, title, docVersionIds) {
    throw new Error("Metode 'createPackageWithDocuments' harus diimplementasi.");
  }

  /**
   * @description Menemukan satu SigningPackage berdasarkan ID dan ID pemilik.
   * @param {string} packageId - ID paket.
   * @param {string} userId - ID user (untuk validasi kepemilikan).
   * @returns {Promise<object|null>}
   */
  async findPackageById(packageId, userId) {
    throw new Error("Metode 'findPackageById' harus diimplementasi.");
  }

  /**
   * @description Memperbarui status sebuah SigningPackage.
   * @param {string} packageId - ID paket.
   * @param {string} status - Status baru (misal: "completed").
   * @returns {Promise<object>}
   */
  async updatePackageStatus(packageId, status) {
    throw new Error("Metode 'updatePackageStatus' harus diimplementasi.");
  }

  /**
   * @description Menyimpan (createMany) array dari data tanda tangan paket.
   * @param {Array<object>} signaturesData - Array objek data TTD.
   * @returns {Promise<object>} Hasil dari createMany (jumlah TTD yang dibuat).
   */
  async createPackageSignatures(signaturesData) {
    throw new Error("Metode 'createPackageSignatures' harus diimplementasi.");
  }

  // ── Soft Delete Operations ─────────────────────────────────────────────

  /**
   * @description Restore paket dari trash (set deletedAt = null) sekaligus
   * me-restore semua dokumen turunan PackageItem yang ada di paket tersebut.
   * @param {string} packageId
   * @returns {Promise<object|null>} Paket yang di-restore, null bila tidak ditemukan.
   */
  async restorePackage(packageId) {
    throw new Error("Metode 'restorePackage' harus diimplementasi.");
  }

  /**
   * @description Cari paket di trash berdasarkan ID (bypass auto-filter deletedAt).
   * @param {string} packageId
   * @returns {Promise<object|null>}
   */
  async findDeletedPackageById(packageId) {
    throw new Error("Metode 'findDeletedPackageById' harus diimplementasi.");
  }

  /**
   * @description List paket di trash.
   * @param {{ page?: number, limit?: number, userId?: string|null }} options
   */
  async findDeletedPackages({ page, limit, userId } = {}) {
    throw new Error("Metode 'findDeletedPackages' harus diimplementasi.");
  }

  /**
   * @description Hard delete paket dari DB (bypass soft delete extension).
   * @param {string} packageId
   */
  async hardDeletePackage(packageId) {
    throw new Error("Metode 'hardDeletePackage' harus diimplementasi.");
  }
}
