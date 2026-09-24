import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../utils/responseHelper.js";
import {
  assertUuid,
  parseGroupId,
  parsePagination,
  safeJsonParse,
} from "../utils/validationUtils.js";
import { formatAvatarUrl } from "../utils/urlHelper.js";
import GroupError from "../errors/GroupError.js";
import {
  getIdempotencyKey,
  hashBuffer,
  hashIdempotencyPayload,
  runIdempotentRequest,
  withReplayMarker,
} from "../lib/idempotency.js";

const MAX_TITLE_LENGTH = 200;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

/**
 * Normalisasi `signerUserIds` dari request.
 * - Kalau undefined/null/empty → array kosong
 * - Kalau sudah array → pakai langsung
 * - Kalau string JSON → parse dengan safeJsonParse
 * - Kalau hasil parse bukan array → throw BadRequest
 *
 * Konsisten di semua endpoint yang menerima signerUserIds.
 */
const parseSignerIds = (raw) => {
  if (raw === undefined || raw === null || raw === "") return [];
  if (Array.isArray(raw)) return raw;

  const parsed = safeJsonParse(raw, "signerUserIds");
  if (!Array.isArray(parsed)) {
    throw GroupError.BadRequest("signerUserIds harus berupa array.");
  }
  return parsed;
};

/**
 * Normalisasi judul dokumen — trim + validasi panjang.
 */
const normalizeTitle = (raw) => {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) {
    throw GroupError.BadRequest("Judul dokumen wajib diisi.");
  }
  if (trimmed.length > MAX_TITLE_LENGTH) {
    throw GroupError.BadRequest(`Judul dokumen maksimal ${MAX_TITLE_LENGTH} karakter.`);
  }
  return trimmed;
};

/**
 * Normalisasi + validasi hash SHA-256 dari frontend.
 * Konsisten dengan D-08 (Documents) & Batch 3 (Group Document lifecycle).
 */
const normalizeSha256Hex = (raw) => {
  if (!raw || typeof raw !== "string" || !SHA256_HEX_REGEX.test(raw.trim())) {
    throw GroupError.BadRequest(
      "Field 'hash' wajib diisi (SHA-256 checksum, 64 karakter hex)."
    );
  }
  return raw.trim().toLowerCase();
};

const normalizeSignerAvatars = (document) => {
  for (const signerRequest of document?.signerRequests || []) {
    if (signerRequest.user) {
      signerRequest.user.profilePictureUrl = formatAvatarUrl(signerRequest.user.profilePictureUrl);
    }
  }
};

/**
 * Controller untuk menangani operasional dokumen di dalam Grup.
 * Memisahkan logika dokumen dari manajemen keanggotaan grup.
 *
 * @param {Object} groupDocumentService - Service khusus dokumen grup.
 * @param {Object} _io - Socket.io instance untuk real-time update (tidak dipakai langsung).
 * @returns {Object} Handler rute untuk dokumen grup.
 */
export const createGroupDocumentController = (groupDocumentService, _io) => {
  return {
    /**
     * Upload dokumen baru khusus untuk grup (multipart/form-data).
     */
    uploadGroupDocument: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const file = req.file;
      const { title, signerUserIds } = req.body;

      // [FIX #21] Validasi file & title sebelum diteruskan ke service
      if (!file) {
        throw GroupError.BadRequest("File dokumen wajib diunggah.");
      }
      const trimmedTitle = normalizeTitle(title);

      // [FIX #22] Konsisten via helper parseSignerIds
      const parsedSigners = parseSignerIds(signerUserIds);

      const idempotencyKey = getIdempotencyKey(req);
      const fingerprint = hashIdempotencyPayload({
        userId,
        groupId,
        title: trimmedTitle,
        signerUserIds: parsedSigners,
        file: {
          name: file.originalname,
          size: file.size,
          mimeType: file.mimetype,
          hash: hashBuffer(file.buffer),
        },
      });

      const { data: newDoc, replayed } = await runIdempotentRequest({
        key: idempotencyKey,
        scope: `groups:${groupId}:documents:upload:${userId}`,
        fingerprint,
        handler: () =>
          groupDocumentService.createGroupDocument(
            userId,
            groupId,
            file,
            trimmedTitle,
            parsedSigners
          ),
      });

      return sendSuccess(
        res,
        replayed ? "Dokumen grup sudah diproses sebelumnya." : "Dokumen grup berhasil diunggah.",
        withReplayMarker(newDoc, replayed),
        replayed ? 200 : 201
      );
    }),

    /**
     * Mendapatkan presigned upload URL untuk direct upload dokumen grup ke Backblaze B2.
     */
    getPresignedUrl: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const { fileName, contentType } = req.body;

      if (!fileName || typeof fileName !== "string") {
        throw GroupError.BadRequest("Nama file ('fileName') wajib diisi.");
      }

      const result = await groupDocumentService.getGroupDocumentPresignedUrl(
        userId,
        groupId,
        fileName,
        contentType
      );

      return sendSuccess(res, "Presigned upload URL berhasil dibuat.", result, 200);
    }),

    /**
     * Konfirmasi direct upload dokumen grup ke Backblaze B2.
     *
     * [D-01/D-08 konsisten] Validasi awal `filePath` + `hash` SHA-256 di controller
     * sebagai defense-in-depth sebelum masuk service.
     */
    confirmDirectUpload: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const { filePath, title, signerUserIds, hash } = req.body;

      // Validasi awal filePath (string non-empty)
      if (!filePath || typeof filePath !== "string") {
        throw GroupError.BadRequest("Field 'filePath' wajib diisi.");
      }

      // Validasi + normalisasi hash SHA-256 (konsisten dengan D-08)
      const normalizedHash = normalizeSha256Hex(hash);

      const trimmedTitle = normalizeTitle(title);
      const parsedSigners = parseSignerIds(signerUserIds);

      const newDoc = await groupDocumentService.confirmGroupDocumentDirectUpload(
        userId,
        groupId,
        {
          filePath,
          title: trimmedTitle,
          signerUserIds: parsedSigners,
          hash: normalizedHash,
        }
      );

      return sendSuccess(res, "Dokumen grup berhasil diverifikasi dan disimpan.", newDoc, 201);
    }),

    /**
     * Memasukkan dokumen pribadi ke dalam grup.
     */
    assignDocumentToGroup: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const { documentId, signerUserIds } = req.body;

      // Validasi documentId dari body sebagai UUID
      assertUuid(documentId, "documentId");

      // Konsisten parse signerUserIds (sebelumnya tidak di-parse!)
      const parsedSigners = parseSignerIds(signerUserIds);

      const updatedDocument = await groupDocumentService.assignDocumentToGroup(
        documentId,
        groupId,
        userId,
        parsedSigners
      );

      return sendSuccess(res, "Dokumen berhasil dimasukkan ke grup.", updatedDocument);
    }),

    /**
     * Melepaskan dokumen dari grup (Mengembalikan menjadi privat).
     */
    unassignDocumentFromGroup: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const { documentId } = req.params;
      const userId = req.user?.id;

      assertUuid(documentId, "documentId");

      await groupDocumentService.unassignDocumentFromGroup(groupId, documentId, userId);

      return sendSuccess(res, "Dokumen berhasil dilepaskan dari grup.");
    }),

    /**
     * Update daftar penanda tangan dokumen grup.
     */
    updateDocumentSigners: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const { documentId } = req.params;
      const { signerUserIds } = req.body;
      const requestorId = req.user?.id;

      assertUuid(documentId, "documentId");

      // [FIX #22] Konsisten via helper
      const parsedSigners = parseSignerIds(signerUserIds);

      const updatedDocument = await groupDocumentService.updateGroupDocumentSigners(
        groupId,
        documentId,
        requestorId,
        parsedSigners
      );

      return sendSuccess(res, "Daftar penanda tangan diperbarui.", updatedDocument);
    }),

    /**
     * Menghapus dokumen grup secara permanen.
     */
    deleteGroupDocument: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const { documentId } = req.params;
      const userId = req.user?.id;

      assertUuid(documentId, "documentId");

      await groupDocumentService.deleteGroupDocument(documentId, userId, groupId);

      return sendSuccess(res, "Dokumen grup berhasil dihapus.");
    }),

    /**
     * Mengambil detail satu dokumen grup tanpa payload detail grup penuh.
     */
    getGroupDocumentDetail: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const { documentId } = req.params;
      const userId = req.user?.id;
      const includeSignatureImages = req.query.includeSignatureImages === "true";

      assertUuid(documentId, "documentId");

      const document = await groupDocumentService.getGroupDocumentDetail(
        groupId,
        documentId,
        userId,
        { includeSignatureImages }
      );

      normalizeSignerAvatars(document);

      return sendSuccess(res, "Detail dokumen grup berhasil diambil.", document);
    }),

    /**
     * Finalisasi proses tanda tangan grup.
     */
    finalizeDocument: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const { documentId } = req.params;
      const requestorId = req.user?.id;
      const auditTrailMode = req.body?.auditTrailMode || "embedded";

      assertUuid(documentId, "documentId");

      const result = await groupDocumentService.finalizeGroupDocument(
        groupId,
        documentId,
        requestorId,
        {
          auditTrailMode,
          // [FIX] Konsisten pakai getIdempotencyKey (sebelumnya req.idempotencyKey || null)
          idempotencyKey: getIdempotencyKey(req),
        }
      );

      // Phase 4: kalau service return job mode, status 202 Accepted.
      if (result?.mode === "job") {
        return res.status(202).json({
          status: "success",
          message: "Permintaan finalisasi dokumen grup diterima dan sedang diproses.",
          data: {
            jobId: result.jobId,
            status: result.status,
            reused: !!result.reused,
            mode: "job",
          },
        });
      }

      return sendSuccess(res, "Dokumen berhasil difinalisasi.", {
        url: result.url,
        accessCode: result.accessCode,
        alreadyFinalized: !!result.alreadyFinalized,
        document: result.document,
      });
    }),

    // ── Trash (Soft Delete) — Group Document ────────────────────────────────

    /**
     * @description Mengambil dokumen grup yang sudah di-soft-delete.
     * @route GET /api/groups/:groupId/documents/trash
     */
    getDeletedGroupDocuments: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const userId = req.user?.id;
      const { page, limit } = parsePagination(req.query);

      const result = await groupDocumentService.getDeletedGroupDocuments(groupId, userId, {
        page,
        limit,
      });
      return sendSuccess(res, "Dokumen terhapus grup berhasil diambil.", result);
    }),

    /**
     * @description Restore dokumen grup dari trash.
     * @route POST /api/groups/:groupId/documents/trash/:documentId/restore
     */
    restoreGroupDocument: asyncHandler(async (req, res) => {
      const groupId = parseGroupId(req.params.groupId);
      const { documentId } = req.params;
      const userId = req.user?.id;

      assertUuid(documentId, "documentId");

      const restored = await groupDocumentService.restoreGroupDocument(
        groupId,
        documentId,
        userId
      );
      return sendSuccess(res, "Dokumen grup berhasil di-restore.", restored);
    }),
  };
};