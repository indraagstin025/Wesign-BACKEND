import { jest } from "@jest/globals";
import { DocumentAccessGuard } from "../../../../src/domain/DocumentAccessGuard.js";
import { DocumentMetadataUseCases } from "../../../../src/application/documents/DocumentMetadataUseCases.js";
import { DocumentFileUrlUseCases } from "../../../../src/application/documents/DocumentFileUrlUseCases.js";
import DocumentError from "../../../../src/errors/DocumentError.js";

describe("Document Security, Authorization & Link Sharing Tests", () => {
  // =================================================================
  // SKENARIO 1: LINK SHARING / IDOR (ORANG LAIN MEMBUKA URL DOKUMEN)
  // =================================================================
  describe("Skenario 1: Proteksi Link Sharing & IDOR pada File URL", () => {
    it("menolak jika orang asing (User B) mencoba membuka/mengambil presigned URL dokumen milik User A", async () => {
      // Arrange
      const ownerId = "user-A-owner";
      const strangerId = "user-B-stranger";
      const documentId = "doc-confidential-001";

      const mockDocument = {
        id: documentId,
        userId: ownerId, // Milik User A
        title: "Laporan Keuangan Rahasia",
        currentVersionId: "ver-001",
        currentVersion: {
          id: "ver-001",
          url: "documents/user-A-owner/rahasia.pdf",
        },
        signerRequests: [],
        versions: [],
      };

      const accessGuard = new DocumentAccessGuard();

      const mockContext = {
        getDocumentById: jest.fn().mockImplementation(async (docId, uId) => {
          // Simulasi verifikasi akses seperti di DocumentUseCases.js
          await accessGuard.verifyAccess(mockDocument, uId, "Anda tidak memiliki izin mengakses dokumen ini.");
          return mockDocument;
        }),
        fileStorage: {
          getSignedUrl: jest.fn(),
        },
      };

      const fileUrlUseCases = new DocumentFileUrlUseCases(mockContext);

      // Act & Assert
      // Saat User B (orang asing) mencoba mengakses endpoint file User A
      await expect(
        fileUrlUseCases.getDocumentFileUrl(documentId, strangerId)
      ).rejects.toThrow(DocumentError.Forbidden("Anda tidak memiliki izin mengakses dokumen ini."));

      // Pastikan presigned storage URL TIDAK pernah digenerate untuk orang asing
      expect(mockContext.fileStorage.getSignedUrl).not.toHaveBeenCalled();
    });

    it("mengizinkan jika pemilik asli (User A) yang meminta URL dokumen miliknya sendiri", async () => {
      // Arrange
      const ownerId = "user-A-owner";
      const documentId = "doc-confidential-001";

      const mockDocument = {
        id: documentId,
        userId: ownerId,
        title: "Laporan Keuangan Rahasia",
        currentVersionId: "ver-001",
        currentVersion: {
          id: "ver-001",
          url: "documents/user-A-owner/rahasia.pdf",
        },
      };

      const accessGuard = new DocumentAccessGuard();

      const mockContext = {
        getDocumentById: jest.fn().mockImplementation(async (docId, uId) => {
          await accessGuard.verifyAccess(mockDocument, uId);
          return mockDocument;
        }),
        fileStorage: {
          getSignedUrl: jest.fn().mockResolvedValue("https://storage.example.com/presigned-url-user-A"),
        },
      };

      const fileUrlUseCases = new DocumentFileUrlUseCases(mockContext);

      // Act
      const result = await fileUrlUseCases.getDocumentFileUrl(documentId, ownerId);

      // Assert
      expect(result).toBe("https://storage.example.com/presigned-url-user-A");
      expect(mockContext.fileStorage.getSignedUrl).toHaveBeenCalledWith(
        "documents/user-A-owner/rahasia.pdf",
        expect.any(Number),
        null
      );
    });
  });

  // =================================================================
  // SKENARIO 2: CELAH STATUS SIGNER REJECTED / CANCELLED DI ACCESS GUARD
  // =================================================================
  describe("Skenario 2: Celah Hak Akses Penanda Tangan Ditolak (Rejected Signer)", () => {
    it("seharusnya menolak akses dokumen jika status signerRequest adalah 'REJECTED'", async () => {
      // Arrange
      const ownerId = "user-owner-01";
      const rejectedSignerId = "user-rejected-02";
      const accessGuard = new DocumentAccessGuard();

      const document = {
        id: "doc-dept-001",
        userId: ownerId,
        groupId: "group-dept-01",
        // Penanda tangan ini sudah ditolak / dibatalkan
        signerRequests: [
          {
            userId: rejectedSignerId,
            status: "REJECTED",
          },
        ],
      };

      // Act & Assert
      // Ekspektasi keamanan: Mantan signer yang sudah di-REJECT tidak boleh lagi membaca dokumen grup!
      await expect(
        accessGuard.verifyAccess(document, rejectedSignerId)
      ).rejects.toThrow();
    });
  });

  // =================================================================
  // SKENARIO 3: CELAH BOLA PADA METADATA UPDATE (SIGNER BUKAN OWNER)
  // =================================================================
  describe("Skenario 3: Celah BOLA (Broken Object Level Authorization) pada Metadata Update", () => {
    it("seharusnya menolak jika penanda tangan (bukan pemilik) mencoba mengubah judul dokumen", async () => {
      // Arrange
      const ownerId = "user-owner-01";
      const invitedSignerId = "user-signer-02";
      const documentId = "doc-legal-contract";

      const mockDocument = {
        id: documentId,
        userId: ownerId, // Milik User Owner
        title: "Perjanjian Kerjasama Resmi",
        currentVersionId: "ver-001",
        // User Signer hanya berhak membaca karena tercatat sebagai personal signer
        currentVersion: {
          id: "ver-001",
          signaturesPersonal: [
            { signerId: invitedSignerId, status: "PENDING" },
          ],
        },
      };

      const accessGuard = new DocumentAccessGuard();

      const mockContext = {
        accessGuard,
        getDocumentById: jest.fn().mockImplementation(async (docId, uId) => {
          // getDocumentById hanya memverifikasi access read/view
          await accessGuard.verifyAccess(mockDocument, uId);
          return mockDocument;
        }),
        documentRepository: {
          findPersonalByTitle: jest.fn().mockResolvedValue(null),
          updateMetadata: jest.fn().mockResolvedValue({
            id: documentId,
            title: "Judul Dimanipulasi Oleh Signer",
          }),
        },
        _invalidateDocsListCache: jest.fn().mockResolvedValue(true),
      };

      const metadataUseCases = new DocumentMetadataUseCases(mockContext);

      // Act & Assert
      // Ekspektasi keamanan: Signer TIDAK BOLEH mengubah judul dokumen milik owner!
      await expect(
        metadataUseCases.updateDocument(documentId, invitedSignerId, {
          title: "Judul Dimanipulasi Oleh Signer",
        })
      ).rejects.toThrow("Hanya pemilik dokumen yang dapat melakukan aksi ini.");

      // Pastikan database TIDAK di-update
      expect(mockContext.documentRepository.updateMetadata).not.toHaveBeenCalled();
    });
  });
});
