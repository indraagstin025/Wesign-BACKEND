import express from "express";
import { body, param } from "express-validator";
import authMiddleware from "../middleware/authMiddleware.js";
import requireIdempotencyKey from "../middleware/requireIdempotencyKey.js";
import { validate } from "../middleware/validate.js";
import { uploadGroupDocument } from "../middleware/uploadMiddleware.js";
import { documentUploadRateLimiter } from "../middleware/rateLimitMiddleware.js";

/**
 * @description Membuat routes Express untuk fitur Grup.
 * @param {object} groupController - Controller manajemen grup (Member, Invoice, CRUD).
 * @param {object} groupDocumentController - Controller khusus dokumen grup.
 * @returns {express.Router} Router Express yang siap digunakan.
 */
export default (groupController, groupDocumentController) => {
    const router = express.Router();

    // 🔒 Middleware Auth berlaku untuk semua route di bawah ini
    router.use(authMiddleware);

    // ==========================================
    // 1. GROUP MANAGEMENT (CRUD)
    // ==========================================

    router.route("/")
        .post(
            body("name").trim().notEmpty().withMessage("Nama grup tidak boleh kosong."),
            validate,
            groupController.createGroup
        )
        .get(
            groupController.getAllUserGroups
        );

    // [BE-4] Endpoint ringan: metadata + counts (tanpa members/documents nested).
    //   HARUS sebelum route umum `/:groupId` di Express agar tidak terbaca sebagai
    //   `:groupId = "summary"` (parseGroupId akan throw 400).
    router.get(
        "/:groupId/summary",
        param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
        validate,
        groupController.getGroupSummary
    );

    // [BE-4] List members paginated.
    router.get(
        "/:groupId/members",
        param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
        validate,
        groupController.getGroupMembers
    );

    router.route("/:groupId")
        .get(
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            validate,
            groupController.getGroupById
        )
        .put(
            [
                param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
                body("name").trim().notEmpty().withMessage("Nama grup tidak boleh kosong."),
            ],
            validate,
            groupController.updateGroup
        )
        .delete(
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            validate,
            groupController.deleteGroup
        );

    // ==========================================
    // 2. MEMBER MANAGEMENT
    // ==========================================

    router.delete(
        "/:groupId/members/:userIdToRemove",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            param("userIdToRemove").isUUID().withMessage("ID User tidak valid (UUID)."),
        ],
        validate,
        groupController.removeMember
    );

    // ==========================================
    // 3. INVITATION SYSTEM
    // ==========================================

    router.post(
        "/invitations/accept",
        body("token").notEmpty().withMessage("Token undangan wajib diisi."),
        validate,
        groupController.acceptInvitation
    );

    router.post(
        "/:groupId/invitations",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            body("role").isIn(["admin_group", "member", "viewer"]).withMessage("Role tidak valid."),
        ],
        validate,
        groupController.createInvitation
    );

    // ==========================================
    // 4. DOCUMENT MANAGEMENT (GROUP CONTEXT)
    // ==========================================

    // GET documents with pagination
    router.get(
        "/:groupId/documents",
        param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
        validate,
        groupController.getGroupDocuments
    );

    // GET deleted documents (trash) for group
    router.get(
        "/:groupId/documents/trash",
        param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
        validate,
        groupDocumentController.getDeletedGroupDocuments
    );

    // POST restore deleted document from group trash
    router.post(
        "/:groupId/documents/trash/:documentId/restore",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            param("documentId").isUUID().withMessage("ID Dokumen tidak valid."),
        ],
        validate,
        groupDocumentController.restoreGroupDocument
    );

    router.post(
        "/:groupId/documents/upload",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            documentUploadRateLimiter,
            uploadGroupDocument.single("file"),
            body("title").notEmpty().withMessage("Judul dokumen wajib diisi."),
        ],
        validate,
        groupDocumentController.uploadGroupDocument
    );

    router.post(
        "/:groupId/documents/presigned-url",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            body("fileName").trim().notEmpty().withMessage("Nama file ('fileName') wajib diisi."),
        ],
        validate,
        groupDocumentController.getPresignedUrl
    );

    router.post(
        "/:groupId/documents/confirm",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            body("filePath").trim().notEmpty().withMessage("Field 'filePath' wajib diisi."),
            body("title").trim().notEmpty().withMessage("Judul dokumen ('title') wajib diisi."),
        ],
        validate,
        groupDocumentController.confirmDirectUpload
    );

    router.put(
        "/:groupId/documents",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            body("documentId").isUUID().withMessage("ID Dokumen tidak valid."),
        ],
        validate,
        groupDocumentController.assignDocumentToGroup
    );

    router.delete(
        "/:groupId/documents/:documentId",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            param("documentId").isUUID().withMessage("ID Dokumen tidak valid."),
        ],
        validate,
        groupDocumentController.unassignDocumentFromGroup
    );

    router.get(
        "/:groupId/documents/:documentId",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            param("documentId").isUUID().withMessage("ID Dokumen tidak valid."),
        ],
        validate,
        groupDocumentController.getGroupDocumentDetail
    );

    router.delete(
        "/:groupId/documents/:documentId/delete",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            param("documentId").isUUID().withMessage("ID Dokumen tidak valid."),
        ],
        validate,
        groupDocumentController.deleteGroupDocument
    );

    router.put(
        "/:groupId/documents/:documentId/signers",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            param("documentId").isUUID().withMessage("ID Dokumen tidak valid."),
            body("signerUserIds").isArray().withMessage("Data signer harus berupa array ID User."),
        ],
        validate,
        groupDocumentController.updateDocumentSigners
    );

    router.post(
        "/:groupId/documents/:documentId/finalize",
        [
            param("groupId").isInt({ min: 1 }).withMessage("ID Grup harus berupa angka."),
            param("documentId").isUUID().withMessage("ID Dokumen tidak valid."),
        ],
        validate,
        requireIdempotencyKey,
        groupDocumentController.finalizeDocument
    );

    return router;
};
