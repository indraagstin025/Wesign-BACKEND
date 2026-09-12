/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data SignatureAssetRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class SignatureAssetRepository {
  async create(data) {
    throw new Error("Metode create belum diimplementasikan.");
  }

  async createWithDefault(data, shouldBeDefault = false) {
    throw new Error("Metode createWithDefault belum diimplementasikan.");
  }

  async findByUser(userId, type = null) {
    throw new Error("Metode findByUser belum diimplementasikan.");
  }

  async findById(id) {
    throw new Error("Metode findById belum diimplementasikan.");
  }

  async findByStorageKey(userId, storageKey) {
    throw new Error("Metode findByStorageKey belum diimplementasikan.");
  }

  async unsetDefaults(userId, type) {
    throw new Error("Metode unsetDefaults belum diimplementasikan.");
  }

  /**
     * Set asset sebagai default. Atomic — bila gagal di tengah, semua isDefault
     *   tetap konsisten (tidak ada state "semua false" yang stuck).
     *
     * [BE-28] Sebelumnya 2 query sequential di luar transaksi. Risk: kalau
     *   `update` ke-2 gagal (network glitch, deadlock), state DB inconsistent —
     *   semua isDefault sudah false dari `updateMany`, tapi tidak ada yang true
     *   lagi. Sekarang `$transaction` rollback otomatis bila ada error di tengah.
     */
  async setDefault(id, userId, type) {
    throw new Error("Metode setDefault belum diimplementasikan.");
  }

  async delete(id) {
    throw new Error("Metode delete belum diimplementasikan.");
  }

  async countByUserAndType(userId, type) {
    throw new Error("Metode countByUserAndType belum diimplementasikan.");
  }

}

export default SignatureAssetRepository;
