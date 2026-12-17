import crypto from "node:crypto";
import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import { VerificationUseCases } from "../../../../src/application/verification/VerificationUseCases.js";

describe("VerificationUseCases (Batch 2A Security & Integrity)", () => {
  let useCases;
  let repositories;

  const signedPdfBuffer = Buffer.from("%PDF-1.4 FINAL SIGNED PDF BYTES");
  const unsignedPdfBuffer = Buffer.from("%PDF-1.4 ORIGINAL UNSIGNED PDF BYTES");
  const signedPdfHash = crypto.createHash("sha256").update(signedPdfBuffer).digest("hex");
  const unsignedPdfHash = crypto.createHash("sha256").update(unsignedPdfBuffer).digest("hex");

  const makePersonalSig = (overrides = {}) => ({
    id: "sig-personal-1",
    status: "SIGNED",
    deletedAt: null,
    signedAt: new Date("2026-10-01T10:00:00.000Z"),
    ipAddress: "203.0.113.10",
    accessCode: null,
    retryCount: 0,
    lockedUntil: null,
    signer: { id: "user-signer", name: "Siti Penanda Tangan", email: "siti@example.com" },
    documentVersion: {
      id: "ver-final",
      url: "documents/user-signer/signed.pdf",
      hash: signedPdfHash,
      signedFileHash: signedPdfHash,
      document: {
        id: "doc-1",
        title: "Kontrak Kerja",
        userId: "user-signer",
        status: "completed",
        deletedAt: null,
        currentVersionId: "ver-final",
        currentVersion: {
          id: "ver-final",
          url: "documents/user-signer/signed.pdf",
          signedFileHash: signedPdfHash,
        },
      },
    },
    ...overrides,
  });

  const makeGroupSig = (overrides = {}) => ({
    id: "sig-group-1",
    status: "SIGNED",
    deletedAt: null,
    signedAt: new Date("2026-10-02T14:30:00.000Z"),
    ipAddress: "203.0.113.20",
    accessCode: null,
    retryCount: 0,
    lockedUntil: null,
    signer: { id: "user-signer-2", name: "Budi Signer Asli", email: "budi@example.com" },
    documentVersion: {
      id: "ver-group-final",
      url: "documents/group/final.pdf",
      hash: signedPdfHash,
      signedFileHash: signedPdfHash,
      document: {
        id: "doc-group-1",
        title: "Perjanjian Grup",
        status: "completed",
        deletedAt: null,
        createdAt: new Date("2026-09-01T00:00:00.000Z"),
        currentVersionId: "ver-group-final",
        currentVersion: {
          id: "ver-group-final",
          url: "documents/group/final.pdf",
          signedFileHash: signedPdfHash,
        },
        owner: { id: "user-owner", name: "Admin Pemilik Dokumen", email: "owner@example.com" },
      },
    },
    ...overrides,
  });

  const makePackageSig = (overrides = {}) => ({
    id: "sig-pkg-1",
    status: "SIGNED",
    deletedAt: null,
    signedAt: new Date("2026-10-03T09:15:00.000Z"),
    ipAddress: "203.0.113.30",
    accessCode: null,
    retryCount: 0,
    lockedUntil: null,
    signer: { id: "user-pkg", name: "Rina Paket", email: "rina@example.com" },
    packageDocument: {
      package: {
        id: "pkg-1",
        status: "completed",
        deletedAt: null,
      },
      docVersion: {
        id: "ver-pkg-final",
        url: "documents/pkg/final.pdf",
        hash: signedPdfHash,
        signedFileHash: signedPdfHash,
        document: {
          id: "doc-pkg-1",
          title: "Lampiran Paket",
          status: "completed",
          deletedAt: null,
          currentVersionId: "ver-pkg-final",
          currentVersion: {
            id: "ver-pkg-final",
            url: "documents/pkg/final.pdf",
            signedFileHash: signedPdfHash,
          },
        },
      },
    },
    ...overrides,
  });

  beforeEach(() => {
    repositories = {
      PERSONAL: {
        findByIdForVerification: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
      },
      GROUP: {
        findByIdForVerification: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
      },
      PACKAGE: {
        findPackageSignatureById: jest.fn().mockResolvedValue(null),
        updateSignature: jest.fn().mockResolvedValue({}),
      },
    };

    useCases = new VerificationUseCases(repositories);
  });

  describe("Integrity & Hash Verification (K-01 / K-02)", () => {
    it("memvalidasi PDF final bertanda tangan sebagai VALID dan menolak PDF asli (unsigned) sebagai INVALID", async () => {
      repositories.PERSONAL.findByIdForVerification.mockResolvedValue(makePersonalSig());

      const validRes = await useCases.verifyUploadedFile("sig-personal-1", "PERSONAL", signedPdfBuffer);
      expect(validRes.verificationStatus).toBe("VALID");
      expect(validRes.isHashMatch).toBe(true);
      expect(validRes.storedFileHash).toBe(signedPdfHash);

      const invalidRes = await useCases.verifyUploadedFile("sig-personal-1", "PERSONAL", unsignedPdfBuffer);
      expect(invalidRes.verificationStatus).toBe("INVALID");
      expect(invalidRes.isHashMatch).toBe(false);
    });

    it("kompatibel mundur: record lama pada versi v1 tanpa signedFileHash tetap memverifikasi terhadap currentVersion.signedFileHash saat dokumen completed", async () => {
      const legacySig = makePersonalSig({
        documentVersion: {
          id: "ver-v1-source",
          url: "documents/user-signer/original.pdf",
          hash: unsignedPdfHash,
          signedFileHash: null,
          document: {
            id: "doc-1",
            title: "Kontrak Legacy",
            userId: "user-signer",
            status: "completed",
            deletedAt: null,
            currentVersionId: "ver-v2-final",
            currentVersion: {
              id: "ver-v2-final",
              url: "documents/user-signer/final.pdf",
              signedFileHash: signedPdfHash,
            },
          },
        },
      });
      repositories.PERSONAL.findByIdForVerification.mockResolvedValue(legacySig);

      const signedRes = await useCases.verifyUploadedFile("sig-personal-1", "PERSONAL", signedPdfBuffer);
      expect(signedRes.verificationStatus).toBe("VALID");
      expect(signedRes.originalDocumentUrl).toBe("documents/user-signer/final.pdf");

      const unsignedRes = await useCases.verifyUploadedFile("sig-personal-1", "PERSONAL", unsignedPdfBuffer);
      expect(unsignedRes.verificationStatus).toBe("INVALID");
    });

    it("Audit-GroupSignature K-02: verifikasi grup menampilkan signer asli dan sig.signedAt, BUKAN owner dan document.createdAt", async () => {
      const groupSig = makeGroupSig();
      repositories.GROUP.findByIdForVerification.mockResolvedValue(groupSig);

      const result = await useCases.verifyUploadedFile("sig-group-1", "GROUP", signedPdfBuffer);

      expect(result.verificationStatus).toBe("VALID");
      expect(result.signerName).toBe("Budi Signer Asli");
      expect(result.signerEmail).toBe("budi@example.com");
      expect(result.signedAt).toEqual(new Date("2026-10-02T14:30:00.000Z"));
    });

    it("memvalidasi signature PACKAGE berstatus SIGNED dengan dokumen completed", async () => {
      repositories.PACKAGE.findPackageSignatureById.mockResolvedValue(makePackageSig());

      const result = await useCases.searchVerifyFile("sig-pkg-1", signedPdfBuffer);
      expect(result.verificationStatus).toBe("VALID");
      expect(result.type).toBe("PACKAGE");
      expect(result.signerName).toBe("Rina Paket");
    });
  });

  describe("Fail-Closed Eligibility Guards (H-01 / H-02 / H-03 / Package K-02)", () => {
    it("menolak signature berstatus DRAFT (tidak bisa dilihat maupun diverifikasi)", async () => {
      repositories.PACKAGE.findPackageSignatureById.mockResolvedValue(
        makePackageSig({ status: "DRAFT", signedAt: null })
      );

      expect(await useCases.getVerificationDetails("sig-pkg-1", "PACKAGE")).toBeNull();
      expect(await useCases.verifyUploadedFile("sig-pkg-1", "PACKAGE", signedPdfBuffer)).toBeNull();
      expect(await useCases.unlockVerification("sig-pkg-1", "PACKAGE", "123456")).toBeNull();
    });

    it("menolak signature yang sudah di-soft-delete (rolled back)", async () => {
      repositories.PERSONAL.findByIdForVerification.mockResolvedValue(
        makePersonalSig({ deletedAt: new Date("2026-10-05T00:00:00.000Z") })
      );

      expect(await useCases.getVerificationDetails("sig-personal-1", "PERSONAL")).toBeNull();
      expect(await useCases.verifyUploadedFile("sig-personal-1", "PERSONAL", signedPdfBuffer)).toBeNull();
    });

    it("menolak dokumen yang belum completed atau sudah di-soft-delete", async () => {
      const pendingDocSig = makeGroupSig();
      pendingDocSig.documentVersion.document.status = "pending";
      repositories.GROUP.findByIdForVerification.mockResolvedValue(pendingDocSig);

      expect(await useCases.getVerificationDetails("sig-group-1", "GROUP")).toBeNull();

      const deletedDocSig = makeGroupSig();
      deletedDocSig.documentVersion.document.deletedAt = new Date();
      repositories.GROUP.findByIdForVerification.mockResolvedValue(deletedDocSig);

      expect(await useCases.verifyUploadedFile("sig-group-1", "GROUP", signedPdfBuffer)).toBeNull();
    });

    it("menolak verifikasi bila tidak ada signedFileHash (tidak pernah fallback ke hash dokumen asli)", async () => {
      const noSignedHashSig = makePersonalSig({
        documentVersion: {
          id: "ver-1",
          url: "documents/user-signer/original.pdf",
          hash: unsignedPdfHash,
          signedFileHash: null,
          document: {
            id: "doc-1",
            title: "Belum Difinalisasi",
            userId: "user-signer",
            status: "completed",
            deletedAt: null,
            currentVersionId: "ver-1",
            currentVersion: {
              id: "ver-1",
              url: "documents/user-signer/original.pdf",
              signedFileHash: null,
            },
          },
        },
      });
      repositories.PERSONAL.findByIdForVerification.mockResolvedValue(noSignedHashSig);

      expect(await useCases.verifyUploadedFile("sig-personal-1", "PERSONAL", unsignedPdfBuffer)).toBeNull();
    });
  });

  describe("PIN Lockout Parity on /verify-file & /unlock (H-04)", () => {
    it("menegakkan increment retryCount dan lockout 30 menit saat PIN salah dikirim ke /verify-file", async () => {
      repositories.PERSONAL.findByIdForVerification.mockResolvedValue(
        makePersonalSig({ accessCode: "SECRET-PIN", retryCount: 0, lockedUntil: null })
      );

      await expect(
        useCases.searchVerifyFile("sig-personal-1", signedPdfBuffer, "WRONG-PIN")
      ).rejects.toThrow("PIN Salah. Sisa percobaan: 2 kali.");

      expect(repositories.PERSONAL.update).toHaveBeenCalledWith("sig-personal-1", { retryCount: 1 });

      // Percobaan ke-3 mengunci selama 30 menit
      repositories.PERSONAL.findByIdForVerification.mockResolvedValue(
        makePersonalSig({ accessCode: "SECRET-PIN", retryCount: 2, lockedUntil: null })
      );

      await expect(
        useCases.searchVerifyFile("sig-personal-1", signedPdfBuffer, "WRONG-PIN-3")
      ).rejects.toThrow("Terlalu banyak percobaan salah. Dokumen dikunci selama 30 menit.");

      expect(repositories.PERSONAL.update).toHaveBeenCalledWith(
        "sig-personal-1",
        expect.objectContaining({
          retryCount: 3,
          lockedUntil: expect.any(Date),
        })
      );
    });

    it("memblokir /verify-file saat lockedUntil masih aktif bahkan tanpa/dengan PIN benar", async () => {
      const futureLock = new Date(Date.now() + 15 * 60 * 1000);
      repositories.PERSONAL.findByIdForVerification.mockResolvedValue(
        makePersonalSig({ accessCode: "SECRET-PIN", retryCount: 3, lockedUntil: futureLock })
      );

      await expect(
        useCases.searchVerifyFile("sig-personal-1", signedPdfBuffer, "SECRET-PIN")
      ).rejects.toThrow(/Dokumen terkunci sementara/);
    });

    it("mereset retryCount saat PIN benar di /verify-file dan memvalidasi hash PDF", async () => {
      repositories.PERSONAL.findByIdForVerification.mockResolvedValue(
        makePersonalSig({ accessCode: "SECRET-PIN", retryCount: 2, lockedUntil: null })
      );

      const res = await useCases.searchVerifyFile("sig-personal-1", signedPdfBuffer, "SECRET-PIN");

      expect(repositories.PERSONAL.update).toHaveBeenCalledWith("sig-personal-1", {
        retryCount: 0,
        lockedUntil: null,
      });
      expect(res.verificationStatus).toBe("VALID");
      expect(res.isLocked).toBe(false);
    });
  });
});
