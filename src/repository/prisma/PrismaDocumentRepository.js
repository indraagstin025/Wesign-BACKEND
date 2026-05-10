/**
 * @description Implementasi Repository untuk model 'Document' menggunakan Prisma.
 */
import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";

export class PrismaDocumentRepository {
  constructor(prisma) {
    this.prisma = prisma;
  }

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
    return this.prisma.$transaction(async (tx) => {
      // Dedup hash & judul HANYA berlaku saat membuat dokumen di lingkup
      // Personal (type !== 'PackageItem'). Untuk `PackageItem` yang dibuat
      // dari `packageService.createPackageMultiUpload`, dedup-nya:
      //   - in-batch: ditangani per request oleh service (cek name+size).
      //   - cross-package: TIDAK di-blok (file yang sama boleh muncul di
      //     beberapa paket berbeda).
      // Tanpa guard `type !== "PackageItem"` di sini, upload paket akan
      // ter-blok `DOCUMENT_ALREADY_EXISTS` / `DOCUMENT_TITLE_EXISTS` oleh
      // dokumen yang sudah ada di bucket Personal milik user yang sama.
      if (type !== "PackageItem") {
        // [FIX #43] Race-safe dedup hash. Scope identik dengan
        // `findByUserAndHash` di `PrismaVersionRepository`: dokumen personal
        // user yang bukan `PackageItem`.
        const dupHash = await tx.documentVersion.findFirst({
          where: {
            hash,
            document: {
              userId,
              groupId: null,
              type: { not: "PackageItem" },
            },
          },
        });
        if (dupHash) {
          throw DocumentError.AlreadyExists();
        }

        // [FIX #43] Race-safe dedup judul, di-scoped ke lingkup Personal.
        const dupTitle = await tx.document.findFirst({
          where: {
            userId,
            title,
            groupId: null,
            type: { not: "PackageItem" },
          },
        });
        if (dupTitle) {
          throw DocumentError.DuplicateTitle(title);
        }
      }

      const initialStatus = type === "General" ? "pending" : "draft";

      const document = await tx.document.create({
        data: {
          userId,
          title,
          type: type,
          status: initialStatus,
        },
      });

      const version = await tx.documentVersion.create({
        data: {
          documentId: document.id,
          userId: userId,
          url,
          hash,
        },
      });

      const updatedDocument = await tx.document.update({
        where: { id: document.id },
        data: { currentVersionId: version.id },
        include: {
          currentVersion: true,
        },
      });

      return updatedDocument;
    });
  }

  /**
   * @description Mengambil semua dokumen milik user, beserta detail versi terkininya DAN tanda tangannya (dengan paginasi).
   *   [FIX #34] try/catch wrapper konsisten dengan repo lain.
   */
  async findAllByUserId(userId, search = "", page = 1, limit = 10, status = "") {
    const skip = (page - 1) * limit;

    const searchFilter = search
        ? {
          OR: [{ title: { contains: search, mode: "insensitive" } }, { type: { contains: search, mode: "insensitive" } }],
        }
        : {};

    const statusFilter = status ? { status: status } : {};

    // [FIX BUG-DOCS-LEAK] Strict-separation: halaman Documents personal HANYA
    // menampilkan dokumen yang user-nya owner DAN bukan dokumen grup/paket.
    //
    // Sebelumnya, OR clause melebar ke 3 sumber:
    //   1. userId: userId
    //   2. group.members.some.userId === userId  (semua doc di grup yg user member)
    //   3. signerRequests.some.userId === userId (doc grup yg user jadi signer)
    // → akibatnya doc grup yang user upload via /dashboard/groups/:id ikut
    //   muncul di /dashboard/documents (laporan dari user, 9 Mei 2026).
    //
    // Sekarang strict: `userId === currentUser AND groupId IS NULL`. Doc grup
    // muncul di `/dashboard/groups/:id`, doc paket di `/dashboard/packages`
    // (sudah dilindungi `type: { not: "PackageItem" }` sejak awal).
    const whereClause = {
      AND: [
        { userId: userId },
        { groupId: null },
        { type: { not: "PackageItem" } },
        searchFilter,
        statusFilter,
      ],
    };

    try {
      const [data, total] = await this.prisma.$transaction([
        this.prisma.document.findMany({
          where: whereClause,
          skip,
          take: limit,
          select: {
            id: true,
            title: true,
            status: true,
            type: true,
            createdAt: true,
            userId: true,
            signerRequests: {
              where: { userId: userId },
              select: { status: true },
            },
            group: {
              select: {
                id: true,
                name: true,
              }
            },
          },
          orderBy: { createdAt: "desc" },
        }),
        this.prisma.document.count({ where: whereClause })
      ]);

      return {
        data,
        meta: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        }
      };
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil daftar dokumen: ${err.message}`);
    }
  }

  /**
   * @description Mengambil satu dokumen lengkap dengan relasi yang dibutuhkan
   *   layer service untuk autorisasi (_verifyAccess) dan rendering UI.
   *
   *   [FIX #31, #45] Otorisasi DIPINDAH ke service layer (`baseDocumentService._verifyAccess`).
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
    try {
      return await this.prisma.document.findUnique({
        where: { id: documentId },
        include: {
          group: {
            select: {
              id: true,
              name: true,
              members: {
                where: { userId: userId },
                select: { role: true },
              },
            },
          },
          signerRequests: { include: { user: true } },
          versions: {
            select: {
              id: true,
              signaturesPersonal: {
                where: { signerId: userId },
                select: { id: true, signerId: true }
              }
            }
          },
          currentVersion: {
            include: {
              // currentVersion.signaturesPersonal TIDAK difilter di sini karena
              // frontend butuh seluruh daftar signer pada versi aktif. Filter
              // berbasis user dilakukan di service `_verifyAccess` (in-memory
              // `matchesUserSig`).
              signaturesPersonal: true,
              signaturesGroup: {
                include: {
                  signer: {
                    select: { id: true, name: true, email: true },
                  },
                },
                orderBy: { signedAt: "asc" },
              },
              packages: {
                include: {
                  package: {
                    select: { userId: true }
                  },
                  signatures: {
                    where: { signerId: userId }
                  }
                }
              },
            },
          },
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil dokumen: ${err.message}`);
    }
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
    return this.prisma.$transaction(async (tx) => {
      // [FIX SECURITY-L10] Race-safe dedup hash di scope grup. Dokumen grup
      // diidentifikasi via `document.groupId`. Hash same di grup yg sama => reject.
      const dupHash = await tx.documentVersion.findFirst({
        where: {
          hash,
          document: { groupId },
        },
      });
      if (dupHash) {
        throw DocumentError.AlreadyExists();
      }

      // [FIX SECURITY-L10] Race-safe dedup judul di scope grup.
      const dupTitle = await tx.document.findFirst({
        where: { groupId, title },
      });
      if (dupTitle) {
        throw DocumentError.DuplicateTitle(title);
      }

      const initialStatus = signerUserIds && signerUserIds.length > 0 ? "pending" : "draft";

      const document = await tx.document.create({
        data: {
          userId,
          groupId,
          title,
          status: initialStatus,
        },
      });

      const version = await tx.documentVersion.create({
        data: {
          documentId: document.id,
          userId,
          url,
          hash,
        },
      });

      await tx.document.update({
        where: { id: document.id },
        data: { currentVersionId: version.id },
      });

      if (signerUserIds && signerUserIds.length > 0) {
        const signerData = signerUserIds.map((signerId) => ({
          documentId: document.id,
          userId: signerId,
          status: "PENDING",
        }));

        await tx.groupDocumentSigner.createMany({
          data: signerData,
        });
      }

      return document;
    });
  }

  /**
   * @description Memperbarui data pada tabel Dokumen (misal: title atau currentVersionId).
   * Ditambahkan pengecekan keberadaan ID untuk menghindari P2025.
   */
  async update(documentId, dataToUpdate) {
    // [FIX SECURITY-H1] Whitelist field di repo level (defense-in-depth).
    // Service & controller sudah masing-masing whitelist (FIX #46, #56), tetapi
    // repo TIDAK boleh percaya input mentah. Bila kelak ada path baru yang lupa
    // sanitasi sebelum call method ini, repo tetap menolak field liar (mis.
    // `userId`, `groupId`, `createdAt`). `currentVersionId` ditangani terpisah
    // sebagai relasi connect/disconnect.
    const ALLOWED_FIELDS = ["title", "type", "status", "signedFileUrl"];
    const { currentVersionId, ...rawOther } = dataToUpdate;

    const finalData = {};
    for (const key of ALLOWED_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(rawOther, key)) {
        finalData[key] = rawOther[key];
      }
    }

    if (currentVersionId !== undefined) {
      if (currentVersionId === null) {
        // Hanya lakukan disconnect jika record memang ada (cegah P2025)
        finalData.currentVersion = { disconnect: true };
      } else {
        finalData.currentVersion = {
          connect: { id: currentVersionId },
        };
      }
    }

    try {
      return await this.prisma.document.update({
        where: { id: documentId },
        data: finalData,
        include: {
          currentVersion: true,
        },
      });
    } catch (err) {
      // [FIX #35] Sebelumnya: P2025 silently `return null` tanpa log apa pun,
      // membuat caller bingung: "document not found" atau "baris hilang setelah
      // pre-check"? Sekarang kita tetap return null (untuk back-compat) namun
      // log warning supaya operator melihatnya bila terjadi di prod.
      if (err.code === "P2025") {
        console.warn(
          `[PrismaDocumentRepository.update] Dokumen '${documentId}' tidak ditemukan saat update (P2025). Mungkin race delete atau ID salah.`
        );
        return null;
      }
      throw CommonError.DatabaseError(`Gagal memperbarui dokumen '${documentId}': ${err.message}`);
    }
  }

  /**
   * @description Mencari satu dokumen berdasarkan kriteria 'where' kustom.
   * Ini dibutuhkan oleh GroupService untuk mencari berdasarkan { id, groupId }.
   * @param {object} query - Objek query Prisma findFirst (misal: { where: { ... } }).
   * @returns {Promise<object|null>}
   */
  // [FIX #34] try/catch wrapper konsisten dengan repo lain.
  async findFirst(query) {
    try {
      return await this.prisma.document.findFirst(query);
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari dokumen: ${err.message}`);
    }
  }

  /**
   * [BARU] Mencari dokumen hanya berdasarkan ID tanpa cek kepemilikan.
   * Digunakan oleh Service untuk validasi delete manual.
   */
  // [FIX #34] try/catch wrapper konsisten dengan repo lain.
  async findByIdSimple(documentId) {
    try {
      return await this.prisma.document.findUnique({
        where: { id: documentId },
        include: {
          group: true,
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mengambil dokumen (simple): ${err.message}`);
    }
  }

  async countByGroupId(groupId) {
    try {
      return await this.prisma.document.count({
        where: { groupId: groupId },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal menghitung dokumen grup: ${err.message}`);
    }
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
    try {
      await this.prisma.document.delete({ where: { id: documentId } });
      return { count: 1 };
    } catch (err) {
      if (err.code === "P2025") {
        // Idempotent: anggap delete sukses bila record sudah tidak ada.
        return { count: 0 };
      }
      throw CommonError.DatabaseError(`Gagal menghapus dokumen '${documentId}': ${err.message}`);
    }
  }
}
