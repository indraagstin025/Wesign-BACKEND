import PackageRepository from "../interface/PackageRepository.js";
import CommonError from "../../errors/CommonError.js";
import { normalizeSignatureStatus } from "../../config/constants.js";
import { SIGNATURE_VALID_METHODS_LIST, SignatureStatus, DocumentStatus, SignatureValidMethods } from "../../config/documentConstants.js";
import { isSameId } from "../../utils/idUtils.js";
import logger from "../../utils/logger.js";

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
            status: DocumentStatus.DRAFT,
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
   * @param {object} params.newVersionData - { userId, url, hash, signedFileHash, auditTrailUrl }
   * @param {string} params.signedFileUrl
   * @returns {Promise<{newVersionId: string}>}
   */
  /**
   * [FASE-4] Row lock helper — mencegah race condition concurrent finalization.
   * SELECT ... FOR UPDATE mengunci row dokumen selama durasi transaksi sehingga
   * request kedua harus menunggu request pertama commit sebelum dapat membaca
   * versionNumber terakhir. Konsisten dengan _lockDocument di PrismaVersionRepository.
   *
   * @param {import("@prisma/client").PrismaClient} tx
   * @param {string} documentId
   */
  async _lockDocument(tx, documentId) {
    await tx.$queryRaw`SELECT id FROM "public"."documents" WHERE id = ${documentId}::uuid FOR UPDATE`;
  }

  async finalizePackageItemDb({
    packageId,
    documentId,
    oldVersionId,
    packageDocumentId,
    newVersionData,
    signedFileUrl,
    accessCode = null,
    signatureIds = null,
  }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // [FASE-4] Kunci row dokumen sebelum baca versionNumber terakhir.
        // Mencegah race condition: dua finalisasi paket paralel untuk dokumen
        // yang sama tidak bisa keduanya baca lastVersion = N dan keduanya
        // mencoba insert versionNumber = N+1 (P2002 document_version_number_unique).
        await this._lockDocument(tx, documentId);

        // Step 1: ambil dokumen untuk dapat scope info & validasi lifecycle + versi aktif.
        const document = await tx.document.findUnique({
          where: { id: documentId },
          select: {
            userId: true,
            groupId: true,
            type: true,
            status: true,
            currentVersionId: true,
            deletedAt: true,
            expiresAt: true,
          },
        });
        if (!document || document.deletedAt) {
          throw CommonError.NotFound(`Dokumen ${documentId} tidak ditemukan.`);
        }
        if (document.groupId != null) {
          throw CommonError.Forbidden("Dokumen grup tidak dapat difinalisasi melalui alur paket.");
        }
        if (document.expiresAt && new Date(document.expiresAt) < new Date()) {
          throw CommonError.BadRequest("Dokumen telah kedaluwarsa dan tidak dapat ditandatangani.");
        }
        if (document.status === DocumentStatus.ARCHIVED || document.status === "rejected") {
          throw CommonError.Conflict(`Dokumen berstatus '${document.status}' tidak dapat difinalisasi.`);
        }
        if (document.currentVersionId && !isSameId(document.currentVersionId, oldVersionId)) {
          throw CommonError.Conflict(
            "Versi dokumen sumber sudah berubah sebelum finalisasi paket. Muat ulang paket pada versi aktif.",
          );
        }

        // Step 2: Create DocumentVersion (signed).
        const lastVersion = await tx.documentVersion.findFirst({
          where: { documentId },
          orderBy: { versionNumber: "desc" },
          select: { versionNumber: true },
        });
        const nextVersionNumber = (lastVersion?.versionNumber || 0) + 1;

        const newVersion = await tx.documentVersion.create({
          data: {
            documentId,
            versionNumber: nextVersionNumber,
            userId: newVersionData.userId,
            url: newVersionData.url,
            storageKey: newVersionData.storageKey || null,
            hash: newVersionData.hash,
            fileSize: newVersionData.fileSize || null,
            pageCount: newVersionData.pageCount || null,
            signedFileHash: newVersionData.signedFileHash || null,
            auditTrailUrl: newVersionData.auditTrailUrl || null,
          },
        });

        // Step 3: Update PackageDocument → versionId baru.
        // PK update path: untuk safety pakai updateMany(id+packageId+
        // oldVersionId) agar walaupun caller pass packageDocumentId, kita
        // tetap menolak update kalau row tersebut punya parent package
        // berbeda atau sudah dimigrasi job paralel ke versionId lain.
        if (packageDocumentId) {
          const result = await tx.packageDocument.updateMany({
            where: {
              id: packageDocumentId,
              packageId,
              docVersionId: oldVersionId,
            },
            data: { docVersionId: newVersion.id },
          });
          if (result.count === 0) {
            throw CommonError.Conflict(
              `PackageDocument ${packageDocumentId} tidak match (packageId/oldVersionId mismatch atau sudah ter-finalize).`,
            );
          }
          if (result.count > 1) {
            // PK unik — count > 1 tidak mungkin terjadi di Postgres,
            // tapi tetap di-guard untuk konsistensi.
            throw CommonError.Conflict(
              `Multiple PackageDocument ter-update (count=${result.count}) untuk PK ${packageDocumentId}.`,
            );
          }
        } else {
          // Legacy fallback (sync flow lama): update by oldVersionId,
          // tapi assert hanya 1 row yang ter-update untuk mencegah
          // race antara dua job/sync write yang menyentuh row sama.
          const result = await tx.packageDocument.updateMany({
            where: { packageId, docVersionId: oldVersionId },
            data: { docVersionId: newVersion.id },
          });
          if (result.count === 0) {
            throw CommonError.Conflict(
              `Tidak ada PackageDocument cocok untuk packageId=${packageId} oldVersionId=${oldVersionId}; ` +
              `kemungkinan sudah di-finalize oleh request lain.`,
            );
          }
          if (result.count > 1) {
            throw CommonError.Conflict(
              `Multiple PackageDocument cocok (count=${result.count}); pakai packageDocumentId untuk update target spesifik.`,
            );
          }
        }

        // Step 4: Update Document → currentVersionId + status + signedFileUrl.
        await tx.document.update({
          where: { id: documentId },
          data: {
            currentVersion: { connect: { id: newVersion.id } },
            status: DocumentStatus.COMPLETED,
            signedFileUrl,
          },
        });

        // Step 5: Tandai seluruh PackageSignature item ini sebagai SIGNED + signedAt
        // (dan sematkan accessCode jika ada) agar konsisten untuk verifikasi,
        // dashboard, dan riwayat penandatanganan.
        if (typeof tx.packageSignature?.updateMany === "function") {
          const validSigIds = Array.isArray(signatureIds) ? signatureIds.filter(Boolean) : [];
          let sigWhere = null;
          if (validSigIds.length > 0) {
            sigWhere = { id: { in: validSigIds } };
          } else if (packageDocumentId) {
            sigWhere = { packageDocumentId };
          } else {
            sigWhere = { packageDocument: { packageId, docVersionId: newVersion.id } };
          }

          await tx.packageSignature.updateMany({
            where: sigWhere,
            data: {
              status: SignatureStatus.SIGNED,
              signedAt: new Date(),
              ...(accessCode ? { accessCode } : {}),
            },
          });
        }

        return { newVersionId: newVersion.id };
      });
    } catch (error) {
      if (error instanceof CommonError) throw error;
      throw CommonError.DatabaseError(`Gagal finalize package item: ${error.message}`);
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
          userId: userId,
        },
        select: { id: true },
      });

      if (!hasAccess) {
        throw CommonError.NotFound(`Paket tanda tangan dengan ID '${packageId}' tidak ditemukan.`);
      }

      // Step 2: Fetch data lengkap (tanpa OR clause — langsung by PK, jauh lebih cepat)
      // [BE-16] `signatures: true` sebelumnya = full row termasuk
      //   `signatureImageUrl` base64 (bisa ratusan KB per signature). Backend
      //   cuma butuh `id` (untuk cleanup retry di signPackage `partial_failure`)
      //   dan `signerId` (untuk access guard discovery). Frontend tidak consume
      //   `signatures` di response detail paket — drop signatureImageUrl saving
      //   ratusan KB per response.
      return await this.prisma.signingPackage.findUnique({
        where: { id: packageId },
        include: {
          documents: {
            orderBy: { order: "asc" },
            include: {
              signatures: {
                select: {
                  id: true,
                  signerId: true,
                  pageNumber: true,
                  positionX: true,
                  positionY: true,
                  width: true,
                  height: true,
                  method: true,
                  category: true,
                  createdAt: true,
                  // BUKAN: signatureImageUrl (base64), accessCode (sensitive),
                  //         metadata, ipAddress, userAgent — tidak dipakai consumer
                },
              },
              docVersion: {
                include: {
                  document: {
                    select: {
                      id: true,
                      title: true,
                      status: true,
                      signedFileUrl: true,
                      userId: true,
                      groupId: true,
                      type: true,
                      deletedAt: true,
                    },
                  },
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
        where: { id: packageId },
        data: { status: status },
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
        logger.warn(`[Repo] PackageDocument tidak ditemukan untuk dipindahkan. Pkg: ${packageId}, Ver: ${oldVersionId}`);
      }

      return result;
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal memindahkan versi dokumen paket: ${error.message}`);
    }
  }

    /**
   * @description Menyimpan banyak signature sekaligus dalam SATU transaksi
   * dengan **jaminan urutan** hasil sesuai urutan input.
   *
   * [BUG-01 FIX] Sebelumnya memakai `createManyAndReturn` (Prisma 5.14+)
   * yang mengembalikan row dalam urutan **arbitrary** — Prisma tidak
   * menjamin urutan return. Caller melakukan index-based mapping
   * `createdSignatures[i].id` sehingga ID signature bisa tertukar antar
   * posisi. Akibatnya PDF final menampilkan tanda tangan di koordinat
   * salah dan audit trail merujuk signer yang salah.
   *
   * Perbaikan: selalu pakai `$transaction([...])`. Prisma **menjamin**
   * urutan array hasil sama dengan urutan array promise input.
   *
   * Trade-off: N individual INSERT dalam 1 transaksi (bukan 1 bulk).
   * Untuk paket (≤5 dok × ≤3 TTD = max 15 insert), dampak performa
   * negligible dibanding risiko data integrity yang signifikan.
   *
   * @param {object[]} signaturesData
   * @returns {Promise<object[]>} Array of created signatures dengan urutan
   *   **dijamin identik** dengan `signaturesData`.
   */
  async createPackageSignatures(signaturesData) {
    try {
    
      const sanitized = signaturesData.map(data => {
        const d = { ...data };

        // 1. Normalisasi: transform nilai ekuivalen yang diketahui
        if (d.method === 'signature') d.method = SignatureValidMethods.CANVAS;

        // 2. Default: jika method tidak disediakan
        if (!d.method) d.method = SignatureValidMethods.CANVAS;

        // 3. Validasi: tolak method yang tidak dikenali (bukan silent fallback)
        if (!SIGNATURE_VALID_METHODS_LIST.includes(d.method)) {
          throw CommonError.BadRequest(`Method tanda tangan tidak valid: '${d.method}'. Method yang diizinkan: ${SIGNATURE_VALID_METHODS_LIST.join(', ')}`);
        }

        d.status = normalizeSignatureStatus(d.status || (d.signedAt ? SignatureStatus.SIGNED : SignatureStatus.DRAFT));
        if (d.status === SignatureStatus.SIGNED && !d.signedAt) {
          d.signedAt = new Date();
        } else if (d.status === SignatureStatus.DRAFT && !d.signedAt) {
          d.signedAt = null;
        }

        if (d.consentTimestamp && typeof d.consentTimestamp === 'string') {
          d.consentTimestamp = new Date(d.consentTimestamp);
        }

        // Hapus field undefined agar Prisma tidak error
        if (d.metadata === undefined) delete d.metadata;
        if (d.category === undefined) delete d.category;
        return d;
      });



      // Fallback for older Prisma: create rows inside one transaction so the
      // caller receives exactly the records created for this request.
      return await this.prisma.$transaction(
        sanitized.map((data) => this.prisma.packageSignature.create({ data }))
      );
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
        where: { id: signatureId },
        include: {
          signer: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },

          packageDocument: {
            include: {
              package: {
                select: {
                  id: true,
                  status: true,
                  deletedAt: true,
                },
              },
              docVersion: {
                include: {
                  document: {
                    select: {
                      id: true,
                      title: true,
                      status: true,
                      deletedAt: true,
                      currentVersionId: true,
                      currentVersion: {
                        select: {
                          id: true,
                          url: true,
                          signedFileHash: true,
                        },
                      },
                    },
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
          id: { in: signatureIds },
        },
      });
    } catch (error) {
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
              select: {
                id: true,
                docVersion: {
                  select: {
                    document: { select: { title: true } }
                  }
                },
                  _count: {
                    select: {
                      signatures: {
                        where: { status: SignatureStatus.SIGNED }
                      }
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
          signedCount: pkg.documents.filter(d => d._count.signatures > 0).length,
          previewDoc: pkg.documents[0]?.docVersion?.document?.title || pkg.title || 'Untitled Package',
          documents: undefined, // Hapus raw documents dari response (sudah di-map)
        })),
        meta: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
        },
      };
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mengambil daftar paket: ${error.message}`);
    }
  }


  /**
   * [UPDATE] Update data signature paket (misal: accessCode).
   */
  async updateSignature(signatureId, data) {
    try {
      const updateData = {};
      if (data.accessCode !== undefined) updateData.accessCode = data.accessCode;
      if (data.retryCount !== undefined) updateData.retryCount = data.retryCount;
      if (data.lockedUntil !== undefined) updateData.lockedUntil = data.lockedUntil;
      if (data.storageKey !== undefined) updateData.storageKey = data.storageKey;
      if (data.consentText !== undefined) updateData.consentText = data.consentText;
      if (data.consentTimestamp !== undefined) {
        updateData.consentTimestamp = data.consentTimestamp ? new Date(data.consentTimestamp) : null;
      }
      if (data.signerPublicKey !== undefined) updateData.signerPublicKey = data.signerPublicKey;
      if (data.status !== undefined) {
        updateData.status = normalizeSignatureStatus(data.status);
        if (updateData.status === SignatureStatus.SIGNED && data.signedAt === undefined) {
          updateData.signedAt = new Date();
        }
      }
      if (data.signedAt !== undefined) updateData.signedAt = data.signedAt;

      return await this.prisma.packageSignature.update({
        where: { id: signatureId },
        data: updateData,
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
      const updateData = {};
      if (data.title !== undefined) updateData.title = data.title;
      if (data.label !== undefined) updateData.label = data.label;

      if (Object.keys(updateData).length === 0) {
        throw CommonError.BadRequest('Tidak ada data yang valid untuk diupdate.');
      }

      return await this.prisma.signingPackage.update({
        where: { id: packageId },
        data: updateData,
      });
    } catch (error) {
      if (error instanceof CommonError) throw error;
      if (error.code === "P2025") {
        throw CommonError.NotFound(`Paket dengan ID '${packageId}' tidak ditemukan untuk diupdate.`);
      }
      throw CommonError.DatabaseError(`Gagal update metadata paket: ${error.message}`);
    }
  }

  /**
   * Delete Package Permanently
   *
   * NOTE: Karena `signingPackage` sekarang terdaftar di `softDeleteMiddleware`,
   * call `prisma.signingPackage.delete` akan di-intercept menjadi UPDATE
   * `deletedAt`. Untuk hard-delete (cron / admin), gunakan `hardDeletePackage`.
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

  // ── Soft Delete Operations ──────────────────────────────────────────────

  /**
   * Restore paket dari trash + restore dokumen-dokumen PackageItem yang
   * direferensikan oleh PackageDocument paket ini.
   *
   * Catatan: PackageDocument tidak pernah ikut di-soft-delete (model itu
   * tidak punya kolom deletedAt) sehingga relasi tetap utuh saat package
   * di-soft-delete. Saat restore kita juga set `deletedAt = NULL` di
   * Document yang terkait via PackageDocument → DocumentVersion → Document.
   *
   * @param {string} packageId
   * @returns {Promise<object|null>}
   */
  async restorePackage(packageId) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. Restore paket — bypass extension dengan raw query
        const pkgRows = await tx.$queryRaw`
          UPDATE "public"."signing_packages"
             SET "deleted_at" = NULL, "updated_at" = NOW()
           WHERE "id" = ${packageId}::uuid AND "deleted_at" IS NOT NULL
          RETURNING *
        `;
        const restoredPkg = pkgRows[0] || null;
        if (!restoredPkg) return null;

        // 2. Restore dokumen-dokumen turunan (PackageItem) — set deletedAt = null
        //    via raw query agar tidak di-intercept extension.
        await tx.$executeRaw`
          UPDATE "public"."documents"
             SET "deleted_at" = NULL, "updated_at" = NOW()
           WHERE "deleted_at" IS NOT NULL
             AND "id" IN (
               SELECT DISTINCT dv."document_id"
                 FROM "public"."package_documents" pd
                 JOIN "public"."document_versions" dv ON dv."id" = pd."doc_version_id"
                WHERE pd."package_id" = ${packageId}::uuid
             )
        `;

        return restoredPkg;
      });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal restore paket: ${error.message}`);
    }
  }

  /**
   * Cari paket di trash berdasarkan ID, hanya jika dimiliki oleh `userId`
   * (guard BOLA/IDOR). Bypass auto-filter dengan filter eksplisit
   * `deletedAt: { not: null }`.
   * Menginclude relasi documents untuk keperluan hard delete atau restore.
   */
  async findDeletedPackageById(packageId, userId) {
    try {
      return await this.prisma.signingPackage.findFirst({
        where: { id: packageId, userId, deletedAt: { not: null } },
        include: {
          documents: {
            include: {
              docVersion: {
                include: { document: true },
              },
            },
          },
        },
      });
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mencari paket di trash: ${error.message}`);
    }
  }

  /**
   * List paket di trash dengan paginasi.
   * @param {{page?:number, limit?:number, userId?:string|null}} options
   */
  async findDeletedPackages({ page = 1, limit = 10, userId = null } = {}) {
    try {
      const skip = (page - 1) * limit;
      const where = {
        deletedAt: { not: null },
        ...(userId ? { userId } : {}),
      };

      const [data, total] = await this.prisma.$transaction([
        this.prisma.signingPackage.findMany({
          where,
          orderBy: { deletedAt: "desc" },
          skip,
          take: limit,
          select: {
            id: true,
            title: true,
            label: true,
            status: true,
            createdAt: true,
            deletedAt: true,
            userId: true,
            _count: { select: { documents: true } },
          },
        }),
        this.prisma.signingPackage.count({ where }),
      ]);

      return {
        data: data.map((pkg) => ({
          ...pkg,
          documentCount: pkg._count.documents,
        })),
        meta: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
        },
      };
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal mengambil daftar paket terhapus: ${error.message}`);
    }
  }

  /**
   * Hard delete paket dari DB (bypass soft delete extension).
   * Hanya untuk cron cleanup / super admin. Cascade akan menghapus
   * PackageDocument & PackageSignature otomatis (lihat schema).
   *
   * @param {string} packageId
   */
  async hardDeletePackage(packageId) {
    try {
      await this.prisma.$executeRaw`DELETE FROM "public"."signing_packages" WHERE "id" = ${packageId}::uuid`;
      return { count: 1 };
    } catch (error) {
      throw CommonError.DatabaseError(`Gagal hard delete paket: ${error.message}`);
    }
  }
}

export default PrismaPackageRepository;
