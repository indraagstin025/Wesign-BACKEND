import DocumentRepository from "../interface/DocumentRepository.js";
/**
 * @description Implementasi Repository untuk model 'Document' menggunakan Prisma.
 */
import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_TYPES, USER_QUOTAS } from "../../config/constants.js";
import {
  DocumentScope,
  scopeToWhere,
} from "../../domain/DocumentScope.js";
import logger from "../../utils/logger.js"; 


function readPositiveIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const ROLLBACK_TRANSACTION_MAX_WAIT_MS = readPositiveIntEnv(
  "DOCUMENT_ROLLBACK_TRANSACTION_MAX_WAIT_MS",
  10000
);
const ROLLBACK_TRANSACTION_TIMEOUT_MS = readPositiveIntEnv(
  "DOCUMENT_ROLLBACK_TRANSACTION_TIMEOUT_MS",
  20000
);

export class PrismaDocumentRepository extends DocumentRepository {
  constructor(prisma) {
    super();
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
  async createWithFirstVersion(userId, title, url, hash, type = "General", extraData = {}) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (!DocumentScope.isPackageItemType(type)) {
          const personalScopeWhere = scopeToWhere(DocumentScope.personal(userId));

          // Kuota personal ditegakkan di transaksi yang sama dengan create.
          // Row user dikunci agar dua upload paralel tidak sama-sama lolos
          // saat count berada tepat di bawah batas.
          if (typeof tx.$queryRaw === "function") {
            await tx.$queryRaw`
              SELECT "id"
              FROM "users"
              WHERE "id" = ${userId}::uuid
              FOR UPDATE
            `;
          }

          const personalDocsCount = await tx.document.count({
            where: {
              ...personalScopeWhere,
              deletedAt: null,
            },
          });
          if (personalDocsCount >= USER_QUOTAS.MAX_PERSONAL_DOCS) {
            throw DocumentError.PersonalDocumentQuotaExceeded(
              USER_QUOTAS.MAX_PERSONAL_DOCS,
            );
          }

          const dupHash = await tx.documentVersion.findFirst({
            where: {
              hash,
              document: personalScopeWhere,
            },
          });
          if (dupHash) {
            throw DocumentError.AlreadyExists();
          }

          const dupTitle = await tx.document.findFirst({
            where: {
              ...personalScopeWhere,
              title,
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
            versionNumber: 1,
            userId: userId,
            url,
            storageKey: extraData?.storageKey || null,
            fileSize: extraData?.fileSize || null,
            pageCount: extraData?.pageCount || null,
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
    } catch (err) {
      this._throwDomainDuplicateError(err, { title, hash });
      throw err;
    }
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

    const whereClause = {
      AND: [
        scopeToWhere(DocumentScope.personal(userId)),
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
          // [H-6] Pakai `select` ketat — DocumentAccessGuard hanya butuh
          // `userId`, `status`, dan optional `user` (untuk error msg). Sebelumnya
          // include user penuh (semua field).
          signerRequests: {
            select: {
              userId: true,
              status: true,
              user: { select: { id: true, name: true } },
            },
          },
          // [QP-4] Hanya fetch versi ID + signature match untuk auth check.
          versions: {
            select: {
              id: true,
              signaturesPersonal: {
                where: { signerId: userId },
                select: { id: true, signerId: true },
              },
            },
          },
          currentVersion: {
            include: {
              // [H-6] AccessGuard hanya butuh `signerId` untuk match. Sebelumnya
              // load full row (positionX/Y, signatureImageUrl, dll) sampai 100
              // record per dokumen — payload bisa puluhan KB tidak terpakai.
              signaturesPersonal: {
                where: { signerId: userId },
                select: { id: true, signerId: true },
                take: 100,
              },
              // [H-6] signaturesGroup TIDAK dipakai oleh AccessGuard sama sekali.
              // Caller yang butuh list signature group harus query terpisah
              // (mis. via groupSignatureRepository.findAllByVersionId).
              // Hapus dari findById agar payload turun drastis.
              packages: {
                select: {
                  id: true,
                  package: {
                    select: { userId: true },
                  },
                  signatures: {
                    where: { signerId: userId },
                    select: { id: true, signerId: true },
                  },
                },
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
  async createGroupDocument(userId, groupId, title, url, hash, signerUserIds, options = {}) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const groupScopeWhere = scopeToWhere(DocumentScope.group(groupId));
        const dupHash = await tx.documentVersion.findFirst({
          where: {
            hash,
            document: groupScopeWhere,
          },
        });
        if (dupHash) {
          throw DocumentError.AlreadyExists();
        }

        const dupTitle = await tx.document.findFirst({
          where: { ...groupScopeWhere, title },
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
            versionNumber: 1,
            userId,
            url,
            storageKey: options?.storageKey || null,
            fileSize: options?.fileSize || null,
            pageCount: options?.pageCount || null,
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
    } catch (err) {
      this._throwDomainDuplicateError(err, { title, hash });
      throw err;
    }
  }

  _throwDomainDuplicateError(err, { title } = {}) {
    if (err?.code !== "P2002") return;

    const target = Array.isArray(err.meta?.target)
      ? err.meta.target.join(",")
      : String(err.meta?.target || err.message || "");

    if (
      target.includes("title") ||
      target.includes("documents_personal_title_unique") ||
      target.includes("documents_group_title_unique")
    ) {
      throw DocumentError.DuplicateTitle(title);
    }

    if (
      target.includes("hash") ||
      target.includes("document_versions_personal_hash_unique") ||
      target.includes("document_versions_group_hash_unique")
    ) {
      throw DocumentError.AlreadyExists();
    }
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
   */
  async update(documentId, dataToUpdate, options = {}) {
    const ALLOWED_FIELDS = ["title", "type", "status", "signedFileUrl", "groupId"];
    const { currentVersionId, ...rawOther } = dataToUpdate;

    const finalData = {};
    for (const key of ALLOWED_FIELDS) {
      // Sonar S6653: Object.hasOwn lebih ringkas & aman (ES2022, Node 16.9+)
      if (Object.hasOwn(rawOther, key)) {
        finalData[key] = rawOther[key];
      }
    }

    if (currentVersionId !== undefined) {
      finalData.currentVersionId = currentVersionId;
    }

    const client = options?.transaction || options?.tx || this.prisma;

    try {
      return await client.document.update({
        where: { id: documentId },
        data: finalData,
        include: {
          currentVersion: true,
        },
      });
    } catch (err) {
      if (err.code === "P2025") {
        // N-08: logger.warn, bukan console.warn
        logger.warn(
          `[PrismaDocumentRepository.update] Dokumen '${documentId}' tidak ditemukan saat update (P2025). Mungkin race delete atau ID salah.`
        );
        return null;
      }
      this._throwDomainDuplicateError(err, {
        title: dataToUpdate.title,
        hash: dataToUpdate.hash,
      });
      throw CommonError.DatabaseError(`Gagal memperbarui dokumen '${documentId}': ${err.message}`);
    }
  }
  /**
   * Menjalankan callback transaksi database melalui Prisma client (D-05).
   * @param {Function} action
   * @returns {Promise<*>}
   */
  async withTransaction(action) {
    if (typeof action !== "function") {
      throw CommonError.InternalServerError("Action transaction harus berupa fungsi.");
    }
    return this.prisma.$transaction(async (tx) => action(tx));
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
    // Sonar S7776: Set untuk lookup O(1) dan niat kode yang lebih jelas
    const ALLOWED = new Set(["title", "type"]);
    const safe = {};

    for (const [k, v] of Object.entries(fields)) {
      if (ALLOWED.has(k)) {
        safe[k] = v;
      } else {
        // N-08: logger.warn, bukan console.warn
        logger.warn(
          `[PrismaDocumentRepository.updateMetadata] Field '${k}' di-reject (tidak dalam whitelist user-mutable).`
        );
      }
    }

    if (Object.keys(safe).length === 0) {
      // Tidak ada field valid — return current document tanpa update
      return await this.prisma.document.findUnique({
        where: { id: documentId },
        include: { currentVersion: true },
      });
    }
    return this.update(documentId, safe);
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
    try {
      // Ambil URL file di luar transaksi agar window transaksi DB tetap pendek.
      // File cleanup tetap best-effort setelah commit sukses.
      const versionsToDelete = removedVersionIds.length > 0
        ? await this.prisma.documentVersion.findMany({
            where: {
              documentId,
              id: { in: removedVersionIds },
            },
            select: { id: true, url: true },
          })
        : [];
      const removedFileUrls = versionsToDelete.map((v) => v.url).filter(Boolean);

      return await this.prisma.$transaction(async (tx) => {
        // 1. Update document currentVersionId target + status + clear signedFileUrl
        const updatedDoc = await tx.document.update({
          where: { id: documentId },
          data: {
            currentVersion: { connect: { id: targetVersionId } },
            status: "pending",
            signedFileUrl: null,
          },
          include: {
            currentVersion: true,
          },
        });

        // 2. Hapus signaturePersonal di versi yang akan dihapus (cascade tidak otomatis di Prisma layer).
        if (removedVersionIds.length > 0) {
          await tx.signaturePersonal.deleteMany({
            where: { documentVersionId: { in: removedVersionIds } },
          });

          // 3. Hapus versi yang akan dihapus.
          await tx.documentVersion.deleteMany({
            where: {
              documentId,
              id: { in: removedVersionIds },
            },
          });
        }

        return { updatedDoc, removedFileUrls };
      }, {
        maxWait: ROLLBACK_TRANSACTION_MAX_WAIT_MS,
        timeout: ROLLBACK_TRANSACTION_TIMEOUT_MS,
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal rollback dokumen: ${err.message}`);
    }
  }

  async findPersonalByTitle(userId, title, { excludeDocumentId = null } = {}) {
    try {
      return await this.prisma.document.findFirst({
        where: {
          ...scopeToWhere(DocumentScope.personal(userId)),
          title,
          ...(excludeDocumentId ? { NOT: { id: excludeDocumentId } } : {}),
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari dokumen personal berdasarkan judul: ${err.message}`);
    }
  }

  async findGroupByTitle(groupId, title, { excludeDocumentId = null } = {}) {
    try {
      return await this.prisma.document.findFirst({
        where: {
          ...scopeToWhere(DocumentScope.group(groupId)),
          title,
          ...(excludeDocumentId ? { NOT: { id: excludeDocumentId } } : {}),
        },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari dokumen grup berdasarkan judul: ${err.message}`);
    }
  }

  async findGroupDocumentById(documentId, groupId, { include = null } = {}) {
    try {
      const query = {
        where: {
          id: documentId,
          groupId,
        },
      };
      if (include) query.include = include;
      return await this.prisma.document.findFirst(query);
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari dokumen grup: ${err.message}`);
    }
  }

  /**
   * [BARU] Mencari dokumen hanya berdasarkan ID tanpa cek kepemilikan.
   * Digunakan oleh Service untuk validasi delete manual.
   */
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
        return { count: 0 };
      }
      // [FASE-4] P2003: dokumen masih memiliki relasi FK aktif yang mencegah penghapusan
      if (err.code === "P2003") {
        throw CommonError.Conflict("Dokumen masih memiliki relasi aktif (paket atau versi yang direferensikan). Selesaikan atau hapus relasi terlebih dahulu.");
      }
      throw CommonError.DatabaseError(`Gagal menghapus dokumen '${documentId}': ${err.message}`);
    }
  }

  // ── Soft Delete Operations ──────────────────────────────────────────────

  /**
   * Restore dokumen yang sudah di-soft-delete.
   * @param {string} documentId
   * @returns {Promise<object>} Dokumen yang di-restore
   */
  async restore(documentId) {
    try {
      // Bypass extension auto-filter dengan raw update
      return await this.prisma.$queryRaw`
        UPDATE "public"."documents" SET "deleted_at" = NULL, "updated_at" = NOW()
        WHERE "id" = ${documentId}::uuid AND "deleted_at" IS NOT NULL
        RETURNING *
      `.then(rows => rows[0] || null);
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal restore dokumen: ${err.message}`);
    }
  }

  /**
   * Cari satu dokumen yang sudah di-soft-delete berdasarkan ID.
   * Bypass auto-filter deletedAt.
   */
  async findDeletedById(documentId) {
    try {
      return await this.prisma.document.findFirst({
        where: { id: documentId, deletedAt: { not: null } },
      });
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal mencari dokumen di trash: ${err.message}`);
    }
  }

  /**
   * Hard delete — hapus permanen dari DB (bypass soft delete middleware).
   * Hanya untuk cron cleanup atau super admin.
   * @param {string} documentId
   */
  async hardDelete(documentId) {
    try {
      // Gunakan raw query untuk bypass middleware soft delete
      await this.prisma.$executeRaw`DELETE FROM "public"."documents" WHERE "id" = ${documentId}::uuid`;
      return { count: 1 };
    } catch (err) {
      throw CommonError.DatabaseError(`Gagal hard delete dokumen: ${err.message}`);
    }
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
    const skip = (page - 1) * limit;
    const where = {
      deletedAt: { not: null },
      ...(userId ? { userId } : {}),
      ...(scope === "personal"
        ? {
            groupId: null,
            type: { not: DOCUMENT_TYPES.PACKAGE_ITEM },
          }
        : {}),
      ...(scope === "group" && groupId != null
        ? { groupId }
        : {}),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.document.findMany({
        where,
        orderBy: { deletedAt: "desc" },
        skip,
        take: limit,
        include: {
          owner: { select: { id: true, name: true, email: true } },
        },
      }),
      this.prisma.document.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }
}

export default PrismaDocumentRepository;
