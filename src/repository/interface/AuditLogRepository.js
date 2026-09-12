/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data AuditLogRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class AuditLogRepository {
  /**     * Mencatat aktivitas admin/sistem     */
  async createLog(data) {
    throw new Error("Metode createLog belum diimplementasikan.");
  }

  async findAllLogs(page = 1, limit = 10) {
    throw new Error("Metode findAllLogs belum diimplementasikan.");
  }

}

export default AuditLogRepository;
