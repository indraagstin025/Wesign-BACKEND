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

      // [FIX #43] Race-safe dedup judul.
      const dupTitle = await tx.document.findFirst({
        where: { userId, title, groupId: null },
      });
      if (dupTitle) {
        throw DocumentError.DuplicateTitle(title);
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
        {
          OR: [
            { userId: userId }, 
            { group: { members: { some: { userId: userId } } } },
            { signerRequests: { some: { userId: userId } } }
          ],
        },
        { type: { not: "PackageItem" } },
        searchFilter,
        statusFilter,
      ],
    };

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
  }

  async findById(documentId, userId) {
    const doc = await this.prisma.document.findUnique({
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
              select: { id: true }
            }
          }
        },
        currentVersion: {
          include: {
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

    if (!doc) return null;

    const sUserId = String(userId);
    const isOwner = String(doc.userId) === sUserId;
    const isMember = doc.group && doc.group.members.length > 0;
    const isGroupSigner = doc.signerRequests && doc.signerRequests.some(req => String(req.userId) === sUserId);
    
    // Personal Signer check (Deep: Check across ALL versions)
    const isPersonalSigner = doc.versions?.some(v => v.signaturesPersonal?.length > 0);
    
    // Package Signer check (Full: Signer OR Package Owner)
    const isPackageSigner = doc.currentVersion?.packages?.some(pkgDoc => 
      (pkgDoc.package && String(pkgDoc.package.userId) === sUserId) || 
      (pkgDoc.signatures && pkgDoc.signatures.length > 0)
    );

    const isAuthorized = isOwner || isMember || isGroupSigner || isPersonalSigner || isPackageSigner;
    
    if (process.env.NODE_ENV !== "production") {
      console.log(`[AuthDebug] User ${sUserId} Access to ${documentId}:`, {
        isOwner, isMember, isGroupSigner, isPersonalSigner, isPackageSigner, isAuthorized
      });
    }

    if (isAuthorized) return doc;

    return null;
  }

  /**
   * @description Membuat Dokumen Grup + Versi + Daftar Penanda Tangan (Transaction).
   * Ini adalah inti inisialisasi Group Signing. Status otomatis jadi PENDING jika ada signer.
   */
  async createGroupDocument(userId, groupId, title, url, hash, signerUserIds) {
    return this.prisma.$transaction(async (tx) => {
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
    const { currentVersionId, ...otherData } = dataToUpdate;

    const finalData = {
      ...otherData,
    };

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
      // Jika record sedang dihapus atau sudah hilang, abaikan dengan aman
      if (err.code === "P2025") return null;
      throw err;
    }
  }

  /**
   * @description Mencari satu dokumen berdasarkan kriteria 'where' kustom.
   * Ini dibutuhkan oleh GroupService untuk mencari berdasarkan { id, groupId }.
   * @param {object} query - Objek query Prisma findFirst (misal: { where: { ... } }).
   * @returns {Promise<object|null>}
   */
  async findFirst(query) {
    return this.prisma.document.findFirst(query);
  }

  /**
   * [BARU] Mencari dokumen hanya berdasarkan ID tanpa cek kepemilikan.
   * Digunakan oleh Service untuk validasi delete manual.
   */
  async findByIdSimple(documentId) {
    return this.prisma.document.findUnique({
      where: { id: documentId },

      include: {
        group: true,
      },
    });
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
   * [UPDATE] Menghapus dokumen murni berdasarkan ID.
   * Menggunakan deleteMany agar tidak throw error P2025 jika record sudah hilang.
   */
  async deleteById(documentId) {
    return this.prisma.document.deleteMany({
      where: { id: documentId },
    });
  }
}
