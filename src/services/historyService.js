import CommonError from "../errors/CommonError.js";

export class HistoryService {
  /**
   * Inisialisasi HistoryService dengan repository data histori.
   * Repository wajib diberikan untuk memastikan service dapat melakukan query.
   * @class
   * @constructor
   * @param {import('../repository/interface/HistoryRepository.js').HistoryRepository} historyRepository
   * Repository yang menangani penyimpanan & pengambilan riwayat penandatanganan dokumen.
   * @throws {CommonError} Jika repository tidak di-pass saat inisialisasi.
   */
  constructor(historyRepository) {
    if (!historyRepository) {
      throw CommonError.InternalServerError("HistoryService: historyRepository harus disediakan.");
    }
    this.historyRepository = historyRepository;
  }

  /**
   * Mengambil seluruh riwayat aktivitas tanda tangan dokumen berdasarkan userId.
   *
   * **Alur kerja:**
   * 1. Service melakukan query paralel untuk mengambil:
   *    - Riwayat tanda tangan personal
   *    - Riwayat tanda tangan dokumen grup
   *    - Riwayat tanda tangan paket
   * 2. Hasil dari tiap tipe tanda tangan kemudian diformat ke struktur data seragam.
   * 3. Semua hasil digabung menjadi satu array.
   * 4. Data diurutkan berdasarkan tanggal terbaru.
   * 5. [BE-20] Bila `page` & `limit` diberikan, slice ke page yang diminta.
   *    Ini memo: data tetap di-load semua (3× query) lalu sort+slice di
   *    Node.js memory. Untuk full pagination DB-side, perlu rewrite ke
   *    raw query `UNION ALL` dengan `ORDER BY signedAt LIMIT` (lebih
   *    kompleks, planning di iterasi berikutnya saat user-base besar).
   *
   * @async
   * @param {string} userId ID user yang ingin diambil histori tanda tangannya.
   * @param {object} [options]
   * @param {number} [options.page=1]
   * @param {number} [options.limit=50]
   * @returns {Promise<{data: Array<Object>, meta?: {total, page, limit, totalPages}}>}
   *   Untuk back-compat: bila `page` tidak diberikan (call lama), return
   *   array langsung (tanpa wrap). Bila ada `page`, return `{ data, meta }`.
   */
  async getUserSigningHistory(userId, { page, limit } = {}) {
    const [personalSigs, groupSigs, packageSigs] = await Promise.all([this.historyRepository.findPersonalSignatures(userId), this.historyRepository.findGroupSignatures(userId), this.historyRepository.findPackageSignatures(userId)]);

    const formattedPersonal = personalSigs.map((sig) => ({
      id: sig.id,
      type: "PERSONAL",
      documentTitle: sig.documentVersion?.document?.title || "Unknown Document",
      signedAt: sig.signedAt,
      ipAddress: sig.ipAddress,
    }));

    const formattedGroup = groupSigs.map((sig) => ({
      id: sig.id,
      type: "GROUP",
      documentTitle: sig.documentVersion?.document?.title || "Unknown Document",
      signedAt: sig.signedAt,
      ipAddress: sig.ipAddress,
    }));

    const formattedPackage = packageSigs.map((sig) => ({
      id: sig.id,
      type: "PACKAGE",
      documentTitle: sig.packageDocument?.docVersion?.document?.title || "Unknown Document",
      signedAt: sig.createdAt,
      ipAddress: sig.ipAddress,
    }));

    const allHistory = [...formattedPersonal, ...formattedGroup, ...formattedPackage];
    allHistory.sort((a, b) => new Date(b.signedAt) - new Date(a.signedAt));

    // [BE-20] Pagination opsional — back-compat: kalau caller tidak pass
    // `page`, return array langsung (mode lama). Caller baru pass page+limit
    // dapat object `{ data, meta }`.
    if (page === undefined && limit === undefined) {
      return allHistory;
    }

    const safePage = Math.max(1, parseInt(page) || 1);
    const safeLimit = Math.min(200, Math.max(1, parseInt(limit) || 50));
    const total = allHistory.length;
    const start = (safePage - 1) * safeLimit;
    const data = allHistory.slice(start, start + safeLimit);

    return {
      data,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }
}
