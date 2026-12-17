import { jest } from "@jest/globals";
import { SigningJobProcessor } from "../../src/workers/signingJobProcessor.js";
import { signPdfDocument } from "../../src/infrastructure/pdf/PdfSigningCore.js";

describe("Worker thread DB pool elimination (PERF-11)", () => {
  it("SigningJobProcessor melakukan pre-fetch sourceVersion dan meneruskannya ke pool.run", async () => {
    const prefetched = {
      id: "ver-1",
      documentId: "doc-1",
      versionNumber: 1,
      userId: "user-1",
      url: "documents/user-1/sample.pdf",
      storageKey: "documents/user-1/sample.pdf",
      hash: "abc123",
      document: { id: "doc-1", title: "Kontrak.pdf" },
    };
    const signingJobRepository = {
      heartbeat: jest.fn().mockResolvedValue(true),
      updateProgress: jest.fn().mockResolvedValue(true),
      markCompleted: jest.fn().mockResolvedValue(true),
    };
    const versionRepository = {
      findForPdfGeneration: jest.fn().mockResolvedValue(prefetched),
    };
    const pdfSigningThreadPool = {
      run: jest.fn().mockResolvedValue({
        publicUrl: "signed-documents/user-1/sample.pdf",
        accessCode: "AC99",
        signedFileHash: "hash-signed",
        auditTrailUrl: null,
      }),
    };

    const processor = new SigningJobProcessor({
      signingJobRepository,
      pdfSigningThreadPool,
      workerId: "worker-test",
      versionRepository,
    });

    const outcome = await processor.process({
      id: "job-1",
      type: "personal",
      userId: "user-1",
      documentId: "doc-1",
      attemptCount: 1,
      maxAttempts: 3,
      payloadJson: {
        documentVersionId: "ver-1",
        signatures: [{ id: "sig-1" }],
        options: { displayQrCode: false },
      },
    });

    expect(outcome).toEqual({ outcome: "completed" });
    expect(versionRepository.findForPdfGeneration).toHaveBeenCalledWith("ver-1");
    expect(pdfSigningThreadPool.run).toHaveBeenCalledWith(
      expect.objectContaining({
        documentVersionId: "ver-1",
        sourceVersion: prefetched,
      }),
      { jobId: "job-1" },
    );
  });

  it("PdfSigningCore menerima sourceVersion pre-fetched tanpa membutuhkan versionRepository", async () => {
    const prevCertPass = process.env.CERT_PASSWORD;
    process.env.CERT_PASSWORD = "test-cert-password";
    const fileStorage = {
      downloadFileAsBuffer: jest.fn().mockRejectedValue(new Error("STOP_AFTER_PREFETCH")),
    };

    try {
      await expect(
        signPdfDocument(
          {
            versionRepository: null,
            fileStorage,
          },
          {
            documentVersionId: "ver-1",
            signaturesToEmbed: [{ id: "sig-1" }],
            sourceVersion: {
              id: "ver-1",
              documentId: "doc-1",
              userId: "user-1",
              url: "documents/user-1/sample.pdf",
              hash: "abc",
              document: { id: "doc-1", title: "Sample.pdf" },
            },
          },
        ),
      ).rejects.toThrow("STOP_AFTER_PREFETCH");

      expect(fileStorage.downloadFileAsBuffer).toHaveBeenCalledWith("documents/user-1/sample.pdf");
    } finally {
      if (prevCertPass === undefined) delete process.env.CERT_PASSWORD;
      else process.env.CERT_PASSWORD = prevCertPass;
    }
  });
});
