import { jest } from "@jest/globals";
import { SigningOutcomeHandlers } from "../../src/workers/signingOutcomeHandlers.js";

describe("SigningOutcomeHandlers", () => {
  it("Batch 2C: personal outcome menolak jika currentVersionId dokumen sudah berubah (stale version)", async () => {
    const versionRepository = {
      findMetadataById: jest.fn().mockResolvedValue({ id: "v-old", documentId: "doc-1" }),
      create: jest.fn(),
    };
    const documentRepository = {
      findByIdSimple: jest.fn().mockResolvedValue({
        id: "doc-1",
        status: "draft",
        currentVersionId: "v-newer",
        deletedAt: null,
      }),
      update: jest.fn(),
    };

    const handlers = new SigningOutcomeHandlers({
      versionRepository,
      documentRepository,
      signatureRepository: {},
    });

    await expect(
      handlers.handle(
        {
          id: "job-stale",
          type: "personal",
          userId: "user-1",
          payloadJson: { documentVersionId: "v-old" },
          resultJson: null,
        },
        {
          publicUrl: "https://cdn.test/signed.pdf",
          signedFileHash: "hash-1",
        },
      ),
    ).rejects.toThrow("Versi dokumen sumber sudah berubah");
    expect(versionRepository.create).not.toHaveBeenCalled();
  });

  it("Batch 2C: personal outcome menolak jika dokumen telah dihapus atau diarsipkan", async () => {
    const versionRepository = {
      findMetadataById: jest.fn().mockResolvedValue({ id: "v-1", documentId: "doc-1" }),
      create: jest.fn(),
    };
    const documentRepository = {
      findByIdSimple: jest.fn().mockResolvedValue({
        id: "doc-1",
        status: "archived",
        currentVersionId: "v-1",
        deletedAt: null,
      }),
      update: jest.fn(),
    };

    const handlers = new SigningOutcomeHandlers({
      versionRepository,
      documentRepository,
      signatureRepository: {},
    });

    await expect(
      handlers.handle(
        {
          id: "job-archived",
          type: "personal",
          userId: "user-1",
          payloadJson: { documentVersionId: "v-1" },
          resultJson: null,
        },
        {
          publicUrl: "https://cdn.test/signed.pdf",
          signedFileHash: "hash-1",
        },
      ),
    ).rejects.toThrow("tidak dapat difinalisasi");
    expect(versionRepository.create).not.toHaveBeenCalled();
  });

  it("menolak tipe job yang tidak dikenal", async () => {
    const handlers = new SigningOutcomeHandlers({
      versionRepository: {},
      documentRepository: {},
      signatureRepository: {},
    });

    await expect(
      handlers.handle({ id: "job-unknown", type: "unknown_type" }, {}),
    ).rejects.toThrow("Tipe job tidak dikenal");
  });
});
