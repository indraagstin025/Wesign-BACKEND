/**
 * Unit Tests untuk DocumentController.
 *
 * Re-write paska FIX #54-#64. File sebelumnya sudah out-of-date (27/36
 * test fail di baseline pre-PR) — dengan asumsi ID dummy non-UUID dan
 * pesan response lama. Test baru fokus pada behavior controller paska
 * fix yang relevan: validasi input, whitelist body, paginasi, dispatch
 * ke service, normalisasi `:id` vs `:documentId`.
 */

import { jest } from "@jest/globals";
import { createDocumentController } from "../../src/controllers/documentController.js";
import CommonError from "../../src/errors/CommonError.js";

// UUID dummy yang valid (lolos `assertUuid`).
const DOC_ID = "11111111-1111-4111-8111-111111111111";
const VER_ID = "22222222-2222-4222-8222-222222222222";

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const runHandler = async (handler, req, res) => {
  const next = jest.fn();
  await handler(req, res, next);
  if (next.mock.calls.length && next.mock.calls[0][0]) {
    throw next.mock.calls[0][0];
  }
};

describe("DocumentController", () => {
  let controller;
  let documentService;

  beforeEach(() => {
    documentService = {
      createDocument: jest.fn(),
      getAllDocuments: jest.fn(),
      getDocumentById: jest.fn(),
      updateDocument: jest.fn(),
      deleteDocument: jest.fn(),
      getDocumentHistory: jest.fn(),
      useOldVersion: jest.fn(),
      deleteVersion: jest.fn(),
      getDocumentFileUrl: jest.fn(),
      getVersionFileUrl: jest.fn(),
      analyzeDocument: jest.fn(),
    };
    controller = createDocumentController(documentService);
  });

  // ---------------------------------------------------------------
  // FIX #54 — validasi createDocument
  // ---------------------------------------------------------------
  describe("[FIX #54] createDocument input validation", () => {
    const baseReq = () => ({
      user: { id: "u-1" },
      params: {},
      query: {},
      body: { title: "Kontrak A" },
      file: { originalname: "k.pdf", buffer: Buffer.from("x") },
    });

    it("Throw BadRequest bila req.file tidak ada (multer middleware tidak attach)", async () => {
      const req = baseReq();
      req.file = undefined;

      await expect(runHandler(controller.createDocument, req, makeRes()))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(documentService.createDocument).not.toHaveBeenCalled();
    });

    it("Throw BadRequest bila title tidak ada", async () => {
      const req = baseReq();
      req.body = {};

      await expect(runHandler(controller.createDocument, req, makeRes()))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(documentService.createDocument).not.toHaveBeenCalled();
    });

    it("Throw BadRequest bila title hanya whitespace", async () => {
      const req = baseReq();
      req.body = { title: "   " };

      await expect(runHandler(controller.createDocument, req, makeRes()))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(documentService.createDocument).not.toHaveBeenCalled();
    });

    it("Trim title sebelum dispatch ke service", async () => {
      const req = baseReq();
      req.body = { title: "  Kontrak  ", type: "General" };
      documentService.createDocument.mockResolvedValue({ id: DOC_ID });

      await runHandler(controller.createDocument, req, makeRes());

      expect(documentService.createDocument).toHaveBeenCalledWith("u-1", req.file, "Kontrak", "General");
    });
  });

  // ---------------------------------------------------------------
  // FIX #58 — paginasi
  // ---------------------------------------------------------------
  describe("[FIX #58] getAllDocuments page/limit sanitation", () => {
    it("Default page=1, limit=10 bila query tidak ada", async () => {
      documentService.getAllDocuments.mockResolvedValue({ data: [], meta: { total: 0 } });

      await runHandler(controller.getAllDocuments, { user: { id: "u-1" }, params: {}, query: {} }, makeRes());

      expect(documentService.getAllDocuments).toHaveBeenCalledWith("u-1", "", 1, 10, "");
    });

    it("Negatif page/limit jatuh ke default", async () => {
      documentService.getAllDocuments.mockResolvedValue({ data: [], meta: {} });
      const req = { user: { id: "u-1" }, params: {}, query: { page: "-5", limit: "-10" } };

      await runHandler(controller.getAllDocuments, req, makeRes());

      expect(documentService.getAllDocuments).toHaveBeenCalledWith("u-1", "", 1, 10, "");
    });

    it("limit yang berlebih di-clamp ke MAX_LIMIT (100)", async () => {
      documentService.getAllDocuments.mockResolvedValue({ data: [], meta: {} });
      const req = { user: { id: "u-1" }, params: {}, query: { limit: "9999" } };

      await runHandler(controller.getAllDocuments, req, makeRes());

      expect(documentService.getAllDocuments).toHaveBeenCalledWith("u-1", "", 1, 100, "");
    });

    it("NaN/string non-angka jatuh ke default", async () => {
      documentService.getAllDocuments.mockResolvedValue({ data: [], meta: {} });
      const req = { user: { id: "u-1" }, params: {}, query: { page: "abc", limit: "" } };

      await runHandler(controller.getAllDocuments, req, makeRes());

      expect(documentService.getAllDocuments).toHaveBeenCalledWith("u-1", "", 1, 10, "");
    });
  });

  // ---------------------------------------------------------------
  // FIX #56 — whitelist body updateDocument
  // ---------------------------------------------------------------
  describe("[FIX #56] updateDocument whitelist body", () => {
    it("Hanya pass field title & type ke service (tolak userId/groupId/dll)", async () => {
      documentService.updateDocument.mockResolvedValue({ id: DOC_ID });
      const req = {
        user: { id: "u-1" },
        params: { id: DOC_ID },
        query: {},
        body: {
          title: "Baru",
          type: "General",
          // Field yang dicoba mass-assign:
          userId: "u-evil",
          groupId: 99,
          currentVersionId: "v-evil",
          signedFileUrl: "evil.pdf",
        },
      };

      await runHandler(controller.updateDocument, req, makeRes());

      expect(documentService.updateDocument).toHaveBeenCalledWith(DOC_ID, "u-1", {
        title: "Baru",
        type: "General",
      });
    });

    it("Empty body lewat tanpa error (service yang menentukan no-op)", async () => {
      documentService.updateDocument.mockResolvedValue({ id: DOC_ID });
      const req = { user: { id: "u-1" }, params: { id: DOC_ID }, query: {}, body: {} };

      await runHandler(controller.updateDocument, req, makeRes());

      expect(documentService.updateDocument).toHaveBeenCalledWith(DOC_ID, "u-1", {});
    });
  });

  // ---------------------------------------------------------------
  // FIX #57 — emit di service, controller tidak emit
  // ---------------------------------------------------------------
  describe("[FIX #57] useOldVersion no longer emits in controller", () => {
    it("Controller hanya dispatch ke service; tidak ada emit/io", async () => {
      // Ini pasti karena kita TIDAK menyertakan `io` saat factory dibuat
      // dan tidak akan crash bila service mengembalikan dokumen grup.
      const grupDoc = { id: DOC_ID, groupId: 7, title: "Grup Doc" };
      documentService.useOldVersion.mockResolvedValue(grupDoc);
      const req = {
        user: { id: "u-1", name: "Alice" },
        params: { documentId: DOC_ID, versionId: VER_ID },
        query: {},
        body: {},
      };

      await runHandler(controller.useOldVersion, req, makeRes());

      // Service dipanggil dengan req agar audit log bisa pakai IP/UA
      expect(documentService.useOldVersion).toHaveBeenCalledWith(DOC_ID, VER_ID, "u-1", req);
    });
  });

  // ---------------------------------------------------------------
  // FIX #59 — getVersionFile honor ?purpose=download
  // ---------------------------------------------------------------
  describe("[FIX #59] getVersionFile honor ?purpose=download", () => {
    it("isDownload=false bila purpose tidak diset (view inline)", async () => {
      documentService.getVersionFileUrl.mockResolvedValue("https://signed/v.pdf");
      const req = {
        user: { id: "u-1" },
        params: { documentId: DOC_ID, versionId: VER_ID },
        query: {},
        body: {},
      };
      const res = makeRes();

      await runHandler(controller.getVersionFile, req, res);

      expect(documentService.getVersionFileUrl).toHaveBeenCalledWith(DOC_ID, VER_ID, "u-1", false);
      const payload = res.json.mock.calls[0][0];
      expect(payload.data.mode).toBe("view");
    });

    it("isDownload=true bila ?purpose=download", async () => {
      documentService.getVersionFileUrl.mockResolvedValue("https://signed/v.pdf");
      const req = {
        user: { id: "u-1" },
        params: { documentId: DOC_ID, versionId: VER_ID },
        query: { purpose: "download" },
        body: {},
      };
      const res = makeRes();

      await runHandler(controller.getVersionFile, req, res);

      expect(documentService.getVersionFileUrl).toHaveBeenCalledWith(DOC_ID, VER_ID, "u-1", true);
      const payload = res.json.mock.calls[0][0];
      expect(payload.data.mode).toBe("download");
    });
  });

  // ---------------------------------------------------------------
  // FIX #61 — `:id` vs `:documentId` normalisasi
  // ---------------------------------------------------------------
  describe("[FIX #61] params id/documentId normalization", () => {
    it("getDocumentById menerima params.id (route /:id)", async () => {
      documentService.getDocumentById.mockResolvedValue({ id: DOC_ID });
      const req = { user: { id: "u-1" }, params: { id: DOC_ID }, query: {}, body: {} };

      await runHandler(controller.getDocumentById, req, makeRes());
      expect(documentService.getDocumentById).toHaveBeenCalledWith(DOC_ID, "u-1");
    });

    it("getDocumentHistory menerima params.documentId (route /:documentId/versions)", async () => {
      documentService.getDocumentHistory.mockResolvedValue([]);
      const req = { user: { id: "u-1" }, params: { documentId: DOC_ID }, query: {}, body: {} };

      await runHandler(controller.getDocumentHistory, req, makeRes());
      expect(documentService.getDocumentHistory).toHaveBeenCalledWith(DOC_ID, "u-1");
    });
  });

  // ---------------------------------------------------------------
  // FIX #63 — assertUuid di params
  // ---------------------------------------------------------------
  describe("[FIX #63] UUID validation pada params", () => {
    it("getDocumentById throw BadRequest bila id bukan UUID", async () => {
      const req = { user: { id: "u-1" }, params: { id: "doc-123" }, query: {}, body: {} };

      await expect(runHandler(controller.getDocumentById, req, makeRes()))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(documentService.getDocumentById).not.toHaveBeenCalled();
    });

    it("useOldVersion throw BadRequest bila versionId bukan UUID", async () => {
      const req = {
        user: { id: "u-1" },
        params: { documentId: DOC_ID, versionId: "not-uuid" },
        query: {},
        body: {},
      };

      await expect(runHandler(controller.useOldVersion, req, makeRes()))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(documentService.useOldVersion).not.toHaveBeenCalled();
    });

    it("deleteVersion throw BadRequest bila documentId bukan UUID", async () => {
      const req = {
        user: { id: "u-1" },
        params: { documentId: "x", versionId: VER_ID },
        query: {},
        body: {},
      };

      await expect(runHandler(controller.deleteVersion, req, makeRes()))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(documentService.deleteVersion).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------
  // FIX #55 — analyzeDocument konsolidasi
  // ---------------------------------------------------------------
  describe("[FIX #55] analyzeDocument single-call delegation", () => {
    it("Memanggil documentService.analyzeDocument tanpa akses langsung ke aiService", async () => {
      documentService.analyzeDocument.mockResolvedValue({ summary: "ok" });
      const req = { user: { id: "u-1" }, params: { documentId: DOC_ID }, query: {}, body: {} };
      const res = makeRes();

      await runHandler(controller.analyzeDocument, req, res);

      expect(documentService.analyzeDocument).toHaveBeenCalledWith(DOC_ID, "u-1");
      expect(documentService.analyzeDocument).toHaveBeenCalledTimes(1);
      // Sanity: tidak ada akses langsung ke aiService dari controller
      // (mock service sengaja TIDAK punya .aiService).
      expect(documentService.getDocumentById).not.toHaveBeenCalled();
      expect(documentService.getDocumentFileUrl).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------
  // FIX #62 — DOCUMENT_FILE_MODE konstanta
  // ---------------------------------------------------------------
  describe("[FIX #62] getDocumentFile uses constant for mode", () => {
    it("?purpose=download → mode 'download'", async () => {
      documentService.getDocumentFileUrl.mockResolvedValue("https://signed/d.pdf");
      const req = {
        user: { id: "u-1" },
        params: { documentId: DOC_ID },
        query: { purpose: "download" },
        body: {},
      };
      const res = makeRes();

      await runHandler(controller.getDocumentFile, req, res);

      expect(documentService.getDocumentFileUrl).toHaveBeenCalledWith(DOC_ID, "u-1", true);
      const payload = res.json.mock.calls[0][0];
      expect(payload.data.mode).toBe("download");
    });

    it("Tanpa purpose → mode 'view'", async () => {
      documentService.getDocumentFileUrl.mockResolvedValue("https://signed/d.pdf");
      const req = { user: { id: "u-1" }, params: { documentId: DOC_ID }, query: {}, body: {} };
      const res = makeRes();

      await runHandler(controller.getDocumentFile, req, res);

      expect(documentService.getDocumentFileUrl).toHaveBeenCalledWith(DOC_ID, "u-1", false);
      const payload = res.json.mock.calls[0][0];
      expect(payload.data.mode).toBe("view");
    });
  });
});
