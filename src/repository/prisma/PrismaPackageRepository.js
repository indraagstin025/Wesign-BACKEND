import { PackageRepository } from "../interface/PackageRepository.js";
import CommonError from "../../errors/CommonError.js";

export class PrismaPackageRepository extends PackageRepository {
  constructor(prisma) {
    super();
    if (!prisma) {
      throw CommonError.InternalServerError("Prisma Client harus disediakan untuk PrismaPackageRepository.");
    }
    this.prisma = prisma;
  }

  /**
   * @param userId
   * @param title
   * @param docVersionIds
   * @returns {Promise<*>}
   */
  async createPackageWithDocuments(userId, title, label, docVersionIds) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const newPackage = await tx.signingPackage.create({
          data: {
            userId: userId,
            title: title || "Paket Dokumen Baru",
            label: label || "General",
            status: "draft",
          },
        });

        const packageDocumentsData = docVersionIds.map((versionId, index) => ({
          packageId: newPackage.id,
          docVersionId: versionId,
          order: index + 1,
        }));

        await tx.packageDocument.createMany({
          data: packageDocumentsData,
        });

        return newPackage;
      });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal membuat paket di database: ${error.message}`);
    }
  }

  /**
   * @param packageId
   * @param userId
   *
   * [QP-3] Sebelumnya: OR clause + nested `some` subquery dalam satu query besar.
   * Sekarang: pisah jadi 2 step — (1) cek akses ringan, (2) fetch data lengkap.
   * Menghindari subquery EXISTS 2 level deep yang tidak bisa pakai index efisien.
   */
  async findPackageById(packageId, userId) {
    try {
      // Step 1: Cek akses (ringan — hanya cek existence, tanpa include berat)
      const hasAccess = await this.prisma.signingPackage.findFirst({
        where: {
          id: packageId,
          OR: [
            { userId: userId },
            {
              documents: {
                some: {
                  signatures: {
                    some: { signerId: userId }
                  }
                }
              }
            }
          ]
        },
        select: { id: true },
      });

      if (!hasAccess) {
        throw CommonError.NotFound(`Paket tanda tangan dengan ID '${packageId}' tidak ditemukan.`);
      }

      // Step 2: Fetch data lengkap (tanpa OR clause — langsung by PK, jauh lebih cepat)
      return await this.prisma.signingPackage.findUnique({
        where: { id: packageId },
        include: {
          documents: {
            orderBy: { order: "asc" },
            include: {
              signatures: true,
              docVersion: {
                include: {
                  document: { select: { id: true, title: true } },
                },
              },
            },
          },
        },
      });
    } catch (error) {
      if (error instanceof CommonError) throw error;
      throw CommonError.DatabaseError(`Gagal mencari paket: ${error.message}`);
    }
  }

  /**
   * @param packageId
   * @param status
   */
  async updatePackageStatus(packageId, status) {
    try {
      return await this.prisma.signingPackage.update({
        where: {id: packageId},
        data: {status: status},
      });
    } catch (error) {
      if (error.code === "P2025") {
        throw CommonError.NotFound(`Paket dengan ID '${packageId}' tidak ditemukan untuk diupdate.`);
      }
      throw CommonError.DatabaseError(`Gagal update status paket: ${error.message}`);
    }
  }

  /**
   * @description Memindahkan relasi PackageDocument dari versi lama (Draft) ke versi baru (Signed).
   *
   * [QP-2] Sebelumnya: `findFirst` + `update` (2 round-trips per dokumen).
   * Sekarang: `updateMany` (1 round-trip). Dalam `signPackage` yang proses
   * N dokumen paralel, ini mengurangi dari 2N ke N round-trips total.
   *
   * @returns {Promise<{count: number}>} Jumlah record yang di-update (0 atau 1).
   */
  async updatePackageDocumentVersion(packageId, oldVersionId, newVersionId) {
    try {
      const result = await this.prisma.packageDocument.updateMany({
        where: {
          packageId: packageId,
          docVersionId: oldVersionId,
        },
        data: {
          docVersionId: newVersionId,
        },
      });

      if (result.count === 0) {
        console.warn(`[Repo] PackageDocument tidak ditemukan untuk dipindahkan. Pkg: ${packageId}, Ver: ${oldVersionId}`);
      }

      return result;
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal memindahkan versi dokumen paket: ${error.message}`);
    }
  }

  /**
   * @description Menyimpan banyak signature sekaligus dalam 1 round-trip.
   *
   * [QP-1] Sebelumnya: `Promise.all(map(create))` — N individual INSERT
   * (N round-trips ke DB). Untuk 5 dokumen × 3 TTD = 15 round-trips.
   * Sekarang: `createManyAndReturn` (Prisma 5.14+) — 1 round-trip.
   * Fallback: `createMany` + `findMany` untuk Prisma < 5.14.
   *
   * @param {object[]} signaturesData
   * @returns {Promise<object[]>} Array of created signatures with IDs
   */
  async createPackageSignatures(signaturesData) {
    try {
      // Prisma 5.14+ supports createManyAndReturn
      if (this.prisma.packageSignature.createManyAndReturn) {
        return await this.prisma.packageSignature.createManyAndReturn({
          data: signaturesData,
        });
      }

      // Fallback for older Prisma: createMany + findMany (2 round-trips, still better than N)
      await this.prisma.packageSignature.createMany({
        data: signaturesData,
      });

      // Fetch back the created records by matching packageDocumentId + signerId
      return await this.prisma.packageSignature.findMany({
        where: {
          OR: signaturesData.map((s) => ({
            packageDocumentId: s.packageDocumentId,
            signerId: s.signerId,
          })),
        },
        orderBy: { createdAt: "asc" },
      });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal menyimpan data tanda tangan paket: ${error.message}`);
    }
  }

  /**
   * Mengambil relasi ke Signer dan Dokumen.
   * UPDATE: Otomatis mengambil ipAddress dan createdAt karena tidak ada 'select' yang membatasi fields utama.
   * @param {string} signatureId
   */
  async findPackageSignatureById(signatureId) {
    try {
      return await this.prisma.packageSignature.findUnique({
        where: {id: signatureId},
        include: {
          signer: {
            select: {
              name: true,
              email: true,
            },
          },

          packageDocument: {
            include: {
              docVersion: {
                include: {
                  document: {
                    select: {title: true},
                  },
                },
              },
            },
          },
        },
      });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mencari signature paket: ${error.message}`);
    }
  }

  /**
   * [FIX SECURITY-L12] Hapus signatures berdasarkan ID.
   *
   * Sebelumnya: error di-swallow (`console.error` saja, tanpa rethrow). Bila
   * rollback signatures gagal di tengah `signPackage`, caller tidak tahu
   * state DB sudah inkonsisten (signatures tetap ada padahal harusnya hilang).
   *
   * Sekarang: error dilempar sebagai `CommonError.DatabaseError` agar caller
   * bisa decide compensating action / surface ke user. Pemanggil yang ingin
   * best-effort cleanup tetap bisa wrap call ini dengan try/catch sendiri
   * & log warn — pilihan eksplisit lebih baik daripada implisit silent fail.
   *
   * @param {string[]} signatureIds
   * @returns {Promise<{count: number}>}
   * @throws {CommonError.DatabaseError}
   */
  async deleteSignaturesByIds(signatureIds) {
    try {
      return await this.prisma.packageSignature.deleteMany({
        where: {
          id: {in: signatureIds},
        },
      });
    } catch (error) {
      console.error("[Repo] Gagal rollback signatures:", error);
      throw CommonError.DatabaseError(
        `Gagal menghapus signatures (rollback): ${error.message}`
      );
    }
  }


  /**
   * [NEW] Fetch all packages for a specific user with server-side pagination.
   * @param {string} userId
   * @param {object} options - { page, limit, status, search }
   * @returns {{ data: object[], meta: { total, page, limit, totalPages } }}
   */
  async findAllPackages(userId, { page = 1, limit = 5, status = null, search = null } = {}) {
    try {
      const skip = (page - 1) * limit;

      const where = {
        userId,
        ...(status ? { status } : {}),
        ...(search ? { title: { contains: search, mode: 'insensitive' } } : {}),
      };

      const [data, total] = await this.prisma.$transaction([
        this.prisma.signingPackage.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
          select: {
            id: true,
            title: true,
            label: true,
            status: true,
            createdAt: true,
            documents: {
              orderBy: { order: 'asc' },
              take: 1,
              select: {
                docVersion: {
                  select: {
                    document: { select: { title: true } }
                  }
                }
              }
            },
            _count: {
              select: { documents: true }
            }
          }
        }),
        this.prisma.signingPackage.count({ where }),
      ]);

      return {
        data: data.map(pkg => ({
          ...pkg,
          documentCount: pkg._count.documents,
          previewDoc: pkg.documents[0]?.docVersion?.document?.title || pkg.title || 'Untitled Package',
        })),
        meta: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
        },
      };
    } catch (error) {
      throw CommonError.DatabaseError(`Failed to fetch package list: ${error.message}`);
    }
  }


  /**
   * [UPDATE] Update data signature paket (misal: accessCode).
   */
  async updateSignature(signatureId, data) {
    try {
      return await this.prisma.packageSignature.update({
        where: {id: signatureId},
        data: {
          accessCode: data.accessCode,
          retryCount: data.retryCount,
          lockedUntil: data.lockedUntil,
        }
      });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal update signature paket: ${error.message}`);
    }
  }

  /**
   * Update data metadata Paket (Title/Label)
   */
  async updatePackage(packageId, data) {
    try {
      return await this.prisma.signingPackage.update({
        where: { id: packageId },
        data: {
          title: data.title,
          label: data.label
        }
      });
    } catch (error) {
       throw CommonError.DatabaseError(`Gagal update metadata paket: ${error.message}`);
    }
  }

  /**
   * Delete Package Permanently
   */
  async deletePackage(packageId) {
    try {
      return await this.prisma.signingPackage.delete({
        where: { id: packageId }
      });
    } catch (error) {
       throw CommonError.DatabaseError(`Gagal menghapus paket: ${error.message}`);
    }
  }
}

