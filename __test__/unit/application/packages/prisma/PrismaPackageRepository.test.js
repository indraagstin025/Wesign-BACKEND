import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { PrismaPackageRepository } from "../../../../../src/repository/prisma/PrismaPackageRepository.js";

describe("PrismaPackageRepository Unit Tests", () => {
  let mockPrisma;
  let repository;

  const mockUserId = "user-123";
  const mockPackageId = "pkg-456";
  const mockDocId = "doc-789";

  beforeEach(() => {
    jest.clearAllMocks();

    mockPrisma = {
      $transaction: jest.fn(async (cbOrArr) => {
        if (typeof cbOrArr === "function") {
          return cbOrArr(mockPrisma);
        }
        return Promise.all(cbOrArr);
      }),
      $queryRaw: jest.fn(),
      $executeRaw: jest.fn(),
      signingPackage: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      packageDocument: {
        createMany: jest.fn(),
        updateMany: jest.fn(),
      },
      document: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      documentVersion: {
        findFirst: jest.fn(),
        create: jest.fn(),
      },
      packageSignature: {
        createManyAndReturn: jest.fn(),
        create: jest.fn(),
        findUnique: jest.fn(),
        deleteMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    repository = new PrismaPackageRepository(mockPrisma);
  });

  describe("Constructor", () => {
    it("melempar InternalServerError jika prisma tidak disediakan", () => {
      expect(() => new PrismaPackageRepository(null)).toThrow(
        "Prisma Client harus disediakan untuk PrismaPackageRepository."
      );
    });
  });

  describe("createPackageWithDocuments", () => {
    it("Happy Path: berhasil membuat signingPackage dan packageDocument dalam transaksi", async () => {
      const createdPkg = { id: mockPackageId, title: "Paket Baru", status: "draft" };
      mockPrisma.signingPackage.create.mockResolvedValue(createdPkg);
      mockPrisma.packageDocument.createMany.mockResolvedValue({ count: 2 });

      const result = await repository.createPackageWithDocuments(
        mockUserId,
        "Paket Baru",
        "Legal",
        ["v-1", "v-2"]
      );

      expect(mockPrisma.signingPackage.create).toHaveBeenCalledWith({
        data: {
          userId: mockUserId,
          title: "Paket Baru",
          label: "Legal",
          status: "draft",
        },
      });
      expect(mockPrisma.packageDocument.createMany).toHaveBeenCalledWith({
        data: [
          { packageId: mockPackageId, docVersionId: "v-1", order: 1 },
          { packageId: mockPackageId, docVersionId: "v-2", order: 2 },
        ],
      });
      expect(result).toEqual(createdPkg);
    });

    it("Negative Path: melempar DatabaseError jika transaksi DB gagal", async () => {
      mockPrisma.signingPackage.create.mockRejectedValue(new Error("Connection error"));

      await expect(
        repository.createPackageWithDocuments(mockUserId, "Title", "Label", ["v-1"])
      ).rejects.toThrow("Gagal membuat paket di database: Connection error");
    });
  });

  describe("finalizePackageItemDb", () => {
    const finalizePayload = {
      packageId: mockPackageId,
      documentId: mockDocId,
      oldVersionId: "v-old",
      packageDocumentId: "pdoc-1",
      newVersionData: {
        userId: mockUserId,
        url: "https://b2.com/signed.pdf",
        hash: "hash-new",
      },
      signedFileUrl: "https://b2.com/signed.pdf",
    };

    it("Happy Path: berhasil mengunci dokumen, membuat versi baru, mengupdate packageDocument dan status dokumen", async () => {
      mockPrisma.$queryRaw.mockResolvedValue([{ id: mockDocId }]);
      mockPrisma.document.findUnique.mockResolvedValue({ userId: mockUserId, type: "PackageItem" });
      mockPrisma.documentVersion.findFirst.mockResolvedValue({ versionNumber: 2 });
      mockPrisma.documentVersion.create.mockResolvedValue({ id: "v-new-3", versionNumber: 3 });
      mockPrisma.packageDocument.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.document.update.mockResolvedValue({ id: mockDocId });

      const result = await repository.finalizePackageItemDb(finalizePayload);

      expect(mockPrisma.documentVersion.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ versionNumber: 3, documentId: mockDocId }),
        })
      );
      expect(mockPrisma.packageDocument.updateMany).toHaveBeenCalledWith({
        where: { id: "pdoc-1", packageId: mockPackageId, docVersionId: "v-old" },
        data: { docVersionId: "v-new-3" },
      });
      expect(mockPrisma.document.update).toHaveBeenCalledWith({
        where: { id: mockDocId },
        data: {
          currentVersion: { connect: { id: "v-new-3" } },
          status: "completed",
          signedFileUrl: "https://b2.com/signed.pdf",
        },
      });
      expect(mockPrisma.packageSignature.updateMany).toHaveBeenCalledWith({
        where: { packageDocumentId: "pdoc-1" },
        data: {
          status: "SIGNED",
          signedAt: expect.any(Date),
        },
      });
      expect(result).toEqual({ newVersionId: "v-new-3" });
    });

    it("Negative Path: melempar NotFound jika dokumen tidak ditemukan", async () => {
      mockPrisma.document.findUnique.mockResolvedValue(null);

      await expect(repository.finalizePackageItemDb(finalizePayload)).rejects.toThrow(
        `Dokumen ${mockDocId} tidak ditemukan.`
      );
    });

    it("Conflict Check: melempar Conflict jika packageDocument tidak cocok atau sudah ter-finalize", async () => {
      mockPrisma.document.findUnique.mockResolvedValue({ userId: mockUserId });
      mockPrisma.documentVersion.findFirst.mockResolvedValue({ versionNumber: 1 });
      mockPrisma.documentVersion.create.mockResolvedValue({ id: "v-new" });
      mockPrisma.packageDocument.updateMany.mockResolvedValue({ count: 0 }); // Tidak ada yang terupdate

      await expect(repository.finalizePackageItemDb(finalizePayload)).rejects.toThrow(
        "PackageDocument pdoc-1 tidak match (packageId/oldVersionId mismatch atau sudah ter-finalize)."
      );
    });

    it("Batch 2C: menolak jika currentVersionId dokumen sudah berubah (stale version)", async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        userId: mockUserId,
        groupId: null,
        status: "draft",
        currentVersionId: "v-newer",
        deletedAt: null,
        expiresAt: null,
      });

      await expect(repository.finalizePackageItemDb(finalizePayload)).rejects.toThrow(
        "Versi dokumen sumber sudah berubah"
      );
      expect(mockPrisma.documentVersion.create).not.toHaveBeenCalled();
    });

    it("Batch 2C: menolak jika dokumen adalah dokumen grup", async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        userId: mockUserId,
        groupId: 42,
        status: "draft",
        currentVersionId: "v-old",
        deletedAt: null,
        expiresAt: null,
      });

      await expect(repository.finalizePackageItemDb(finalizePayload)).rejects.toThrow(
        "Dokumen grup tidak dapat difinalisasi melalui alur paket"
      );
      expect(mockPrisma.documentVersion.create).not.toHaveBeenCalled();
    });

    it("Batch 2C: menolak jika dokumen sudah kedaluwarsa", async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        userId: mockUserId,
        groupId: null,
        status: "draft",
        currentVersionId: "v-old",
        deletedAt: null,
        expiresAt: new Date(Date.now() - 60_000),
      });

      await expect(repository.finalizePackageItemDb(finalizePayload)).rejects.toThrow(
        "kedaluwarsa"
      );
      expect(mockPrisma.documentVersion.create).not.toHaveBeenCalled();
    });

    it("Batch 2C: menolak jika dokumen berstatus archived atau soft-deleted", async () => {
      mockPrisma.document.findUnique.mockResolvedValueOnce({
        userId: mockUserId,
        groupId: null,
        status: "archived",
        currentVersionId: "v-old",
        deletedAt: null,
        expiresAt: null,
      });
      await expect(repository.finalizePackageItemDb(finalizePayload)).rejects.toThrow(
        "tidak dapat difinalisasi"
      );

      mockPrisma.document.findUnique.mockResolvedValueOnce({
        userId: mockUserId,
        groupId: null,
        status: "draft",
        currentVersionId: "v-old",
        deletedAt: new Date(),
        expiresAt: null,
      });
      await expect(repository.finalizePackageItemDb(finalizePayload)).rejects.toThrow(
        `Dokumen ${mockDocId} tidak ditemukan.`
      );
    });
  });

  describe("findPackageById", () => {
    it("Happy Path: berhasil mengembalikan detail paket jika user memiliki akses", async () => {
      mockPrisma.signingPackage.findFirst.mockResolvedValue({ id: mockPackageId });
      const fullPackage = { id: mockPackageId, title: "Detail Paket", documents: [] };
      mockPrisma.signingPackage.findUnique.mockResolvedValue(fullPackage);

      const result = await repository.findPackageById(mockPackageId, mockUserId);

      expect(mockPrisma.signingPackage.findFirst).toHaveBeenCalledWith({
        where: { id: mockPackageId, userId: mockUserId },
        select: { id: true },
      });
      expect(mockPrisma.signingPackage.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: mockPackageId } })
      );
      expect(result).toEqual(fullPackage);
    });

    it("Negative Path: melempar NotFound jika user tidak memiliki akses atau paket tidak ada", async () => {
      mockPrisma.signingPackage.findFirst.mockResolvedValue(null);

      await expect(repository.findPackageById(mockPackageId, mockUserId)).rejects.toThrow(
        `Paket tanda tangan dengan ID '${mockPackageId}' tidak ditemukan.`
      );
    });
  });

  describe("updatePackageStatus", () => {
    it("Happy Path: berhasil memperbarui status paket", async () => {
      const updated = { id: mockPackageId, status: "completed" };
      mockPrisma.signingPackage.update.mockResolvedValue(updated);

      const result = await repository.updatePackageStatus(mockPackageId, "completed");

      expect(mockPrisma.signingPackage.update).toHaveBeenCalledWith({
        where: { id: mockPackageId },
        data: { status: "completed" },
      });
      expect(result).toEqual(updated);
    });

    it("Negative Path: melempar NotFound jika paket tidak ditemukan saat update (P2025)", async () => {
      const p2025Error = new Error("Record to update not found.");
      p2025Error.code = "P2025";
      mockPrisma.signingPackage.update.mockRejectedValue(p2025Error);

      await expect(repository.updatePackageStatus(mockPackageId, "completed")).rejects.toThrow(
        `Paket dengan ID '${mockPackageId}' tidak ditemukan untuk diupdate.`
      );
    });
  });

  describe("updatePackageDocumentVersion", () => {
    it("Happy Path: berhasil memperbarui docVersionId pada packageDocument", async () => {
      mockPrisma.packageDocument.updateMany.mockResolvedValue({ count: 1 });

      const result = await repository.updatePackageDocumentVersion(mockPackageId, "v-old", "v-new");

      expect(mockPrisma.packageDocument.updateMany).toHaveBeenCalledWith({
        where: { packageId: mockPackageId, docVersionId: "v-old" },
        data: { docVersionId: "v-new" },
      });
      expect(result).toEqual({ count: 1 });
    });
  });

  describe("createPackageSignatures", () => {
    it("Happy Path (BUG-01 Fix): memakai $transaction create berurutan agar urutan signature identik input", async () => {
      const signaturesInput = [
        { packageDocumentId: "pdoc-1", signerId: mockUserId, method: "signature" },
        { packageDocumentId: "pdoc-2", signerId: mockUserId, method: "typed", status: "SIGNED" },
      ];
      mockPrisma.packageSignature.create
        .mockResolvedValueOnce({ id: "sig-1", method: "canvas", status: "DRAFT" })
        .mockResolvedValueOnce({ id: "sig-2", method: "typed", status: "SIGNED" });

      const result = await repository.createPackageSignatures(signaturesInput);

      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockPrisma.packageSignature.create).toHaveBeenNthCalledWith(1, {
        data: expect.objectContaining({
          packageDocumentId: "pdoc-1",
          method: "canvas",
          status: "DRAFT",
          signedAt: null,
        }),
      });
      expect(mockPrisma.packageSignature.create).toHaveBeenNthCalledWith(2, {
        data: expect.objectContaining({
          packageDocumentId: "pdoc-2",
          method: "typed",
          status: "SIGNED",
          signedAt: expect.any(Date),
        }),
      });
      expect(result).toEqual([
        { id: "sig-1", method: "canvas", status: "DRAFT" },
        { id: "sig-2", method: "typed", status: "SIGNED" },
      ]);
    });

    it("Negative Path: menolak method tanda tangan yang tidak dikenal", async () => {
      const signaturesInput = [{ packageDocumentId: "pdoc-1", signerId: mockUserId, method: "hack_method" }];

      await expect(repository.createPackageSignatures(signaturesInput)).rejects.toThrow(
        "Method tanda tangan tidak valid: 'hack_method'."
      );
      expect(mockPrisma.packageSignature.create).not.toHaveBeenCalled();
    });
  });

  describe("findPackageSignatureById & deleteSignaturesByIds", () => {
    it("findPackageSignatureById: berhasil mencari signature paket berdasarkan ID", async () => {
      const sigData = { id: "sig-1", signerId: mockUserId };
      mockPrisma.packageSignature.findUnique.mockResolvedValue(sigData);

      const result = await repository.findPackageSignatureById("sig-1");

      expect(mockPrisma.packageSignature.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "sig-1" } })
      );
      expect(result).toEqual(sigData);
    });

    it("deleteSignaturesByIds: berhasil menghapus signatures dan melempar DatabaseError jika gagal", async () => {
      mockPrisma.packageSignature.deleteMany.mockResolvedValue({ count: 2 });
      const result = await repository.deleteSignaturesByIds(["sig-1", "sig-2"]);
      expect(result).toEqual({ count: 2 });

      mockPrisma.packageSignature.deleteMany.mockRejectedValue(new Error("Constraint failure"));
      await expect(repository.deleteSignaturesByIds(["sig-1"])).rejects.toThrow(
        "Gagal menghapus signatures (rollback): Constraint failure"
      );
    });
  });

  describe("findAllPackages", () => {
    it("Happy Path: berhasil mengambil daftar paket dan menghitung signedCount", async () => {
      const rawPackages = [
        {
          id: "pkg-1",
          title: "Paket 1",
          label: "HR",
          status: "pending",
          createdAt: new Date(),
          documents: [
            { docVersion: { document: { title: "Doc HR" } }, _count: { signatures: 1 } },
          ],
          _count: { documents: 1 },
        },
      ];

      mockPrisma.signingPackage.findMany.mockResolvedValue(rawPackages);
      mockPrisma.signingPackage.count.mockResolvedValue(1);

      const result = await repository.findAllPackages(mockUserId, { page: 1, limit: 5 });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].documentCount).toBe(1);
      expect(result.data[0].signedCount).toBe(1);
      expect(result.data[0].previewDoc).toBe("Doc HR");
      expect(result.meta.total).toBe(1);
    });
  });

  describe("updateSignature & updatePackage & deletePackage", () => {
    it("updateSignature: berhasil memperbarui data signature", async () => {
      mockPrisma.packageSignature.update.mockResolvedValue({ id: "sig-1", accessCode: "XYZ" });

      const result = await repository.updateSignature("sig-1", { accessCode: "XYZ", status: "SIGNED" });

      expect(mockPrisma.packageSignature.update).toHaveBeenCalledWith({
        where: { id: "sig-1" },
        data: expect.objectContaining({ accessCode: "XYZ", status: "SIGNED" }),
      });
      expect(result.accessCode).toBe("XYZ");
    });

    it("updatePackage: berhasil memperbarui title dan label paket", async () => {
      mockPrisma.signingPackage.update.mockResolvedValue({ id: mockPackageId, title: "Title Baru" });

      const result = await repository.updatePackage(mockPackageId, { title: "Title Baru", label: "Fin" });

      expect(mockPrisma.signingPackage.update).toHaveBeenCalledWith({
        where: { id: mockPackageId },
        data: { title: "Title Baru", label: "Fin" },
      });
      expect(result.title).toBe("Title Baru");
    });

    it("deletePackage: berhasil memanggil soft delete pada paket", async () => {
      mockPrisma.signingPackage.delete.mockResolvedValue({ id: mockPackageId });

      const result = await repository.deletePackage(mockPackageId);

      expect(mockPrisma.signingPackage.delete).toHaveBeenCalledWith({ where: { id: mockPackageId } });
      expect(result.id).toBe(mockPackageId);
    });
  });

  describe("Soft Delete & Trash Operations", () => {
    it("restorePackage: berhasil me-restore paket dan dokumen child via raw queries", async () => {
      mockPrisma.$queryRaw.mockResolvedValue([{ id: mockPackageId, deletedAt: null }]);
      mockPrisma.$executeRaw.mockResolvedValue(1);

      const result = await repository.restorePackage(mockPackageId);

      expect(mockPrisma.$queryRaw).toHaveBeenCalled();
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
      expect(result.id).toBe(mockPackageId);
    });

    it("restorePackage: mengembalikan null jika paket tidak ditemukan di trash", async () => {
      mockPrisma.$queryRaw.mockResolvedValue([]);

      const result = await repository.restorePackage(mockPackageId);

      expect(result).toBeNull();
    });

    it("findDeletedPackageById: mencari paket di trash", async () => {
      mockPrisma.signingPackage.findFirst.mockResolvedValue({ id: mockPackageId });

      const result = await repository.findDeletedPackageById(mockPackageId);

      expect(mockPrisma.signingPackage.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockPackageId, deletedAt: { not: null } },
        })
      );
      expect(result.id).toBe(mockPackageId);
    });

    it("findDeletedPackages: mengambil daftar paket di trash dengan paginasi", async () => {
      mockPrisma.signingPackage.findMany.mockResolvedValue([
        { id: mockPackageId, _count: { documents: 2 } },
      ]);
      mockPrisma.signingPackage.count.mockResolvedValue(1);

      const result = await repository.findDeletedPackages({ page: 1, limit: 10, userId: mockUserId });

      expect(result.data[0].documentCount).toBe(2);
      expect(result.meta.total).toBe(1);
    });

    it("hardDeletePackage: memanggil raw query DELETE", async () => {
      mockPrisma.$executeRaw.mockResolvedValue(1);

      const result = await repository.hardDeletePackage(mockPackageId);

      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
      expect(result).toEqual({ count: 1 });
    });
  });
});
