import CommonError from "../errors/CommonError.js";

/**
 * @file groupSignatureService.js
 * @description Service untuk manajemen tanda tangan dalam grup (Kolaborasi).
 */
export class GroupSignatureService {
    /**
     * @param {Object} groupSignatureRepository
     * @param {Object} groupDocumentSignerRepository
     * @param {Object} documentRepository
     * @param {Object} versionRepository
     * @param {Object} groupMemberRepository
     * @param {Object} auditService
     * @param {Object} io
     * @param {Object} notificationService
     */
    constructor(
        groupSignatureRepository,
        groupDocumentSignerRepository,
        documentRepository,
        versionRepository,
        groupMemberRepository,
        auditService,
        io,
        notificationService
    ) {
        this.groupSignatureRepository = groupSignatureRepository;
        this.groupDocumentSignerRepository = groupDocumentSignerRepository;
        this.documentRepository = documentRepository;
        this.versionRepository = versionRepository;
        this.groupMemberRepository = groupMemberRepository;
        this.auditService = auditService;
        this.io = io;
        this.notificationService = notificationService;
    }

    /**
     * [DRAFT] Menyimpan Draft Tanda Tangan Group (Auto-save Drag & Drop).
     */
    async saveDraft(userId, documentId, signatureData) {
        const safeUserId = String(userId);

        const document = await this.documentRepository.findByIdSimple(documentId);
        if (!document) throw CommonError.NotFound("Dokumen tidak ditemukan.");

        let targetId = signatureData.id;
        const existingDraft = await this.groupSignatureRepository.findBySignerAndVersion(safeUserId, document.currentVersionId);

        if (existingDraft) {
            targetId = existingDraft.id;
        }

        const payload = {
            id: targetId,
            userId: safeUserId,
            documentVersionId: document.currentVersionId,
            status: "draft",
            method: signatureData.method || "canvas",
            signatureImageUrl: signatureData.signatureImageUrl,
            positionX: signatureData.positionX,
            positionY: signatureData.positionY,
            pageNumber: signatureData.pageNumber,
            width: signatureData.width || 0,
            height: signatureData.height || 0,
        };

        const result = existingDraft ? await this.groupSignatureRepository.update(targetId, payload) : await this.groupSignatureRepository.create(payload);

        // ✅ HUBUNGKAN: Pastikan SignerRequest di-link ke ID tanda tangan ini (Penting untuk Sinkronisasi Awal)
        await this.groupDocumentSignerRepository.updateSignatureId(documentId, safeUserId, result.id);

        this._emitToGroup(document.groupId, "group_document_update", {
            action: "draft_saved",
            documentId,
            userId: safeUserId,
        });

        return result;
    }

    /**
     * [UPDATE POSITION] Update posisi draft group (Drag/Resize).
     */
    async updateDraftPosition(userId, signatureId, positionData) {
        // ✅ Security: Verifikasi kepemilikan draft
        const existing = await this.groupSignatureRepository.findById(signatureId);
        if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
        if (String(existing.signerId) !== String(userId)) {
            throw CommonError.Forbidden("Anda tidak memiliki izin mengubah posisi tanda tangan ini.");
        }

        const updated = await this.groupSignatureRepository.update(signatureId, {
            positionX: positionData.positionX,
            positionY: positionData.positionY,
            width: positionData.width,
            height: positionData.height,
            pageNumber: positionData.pageNumber,
        });
        return updated;
    }

    /**
     * [DELETE] Hapus Draft Group.
     */
    async deleteDraft(userId, signatureId) {
        // ✅ Security: Verifikasi kepemilikan draft
        const existing = await this.groupSignatureRepository.findById(signatureId);
        if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
        if (String(existing.signerId) !== String(userId)) {
            throw CommonError.Forbidden("Anda tidak memiliki izin menghapus tanda tangan ini.");
        }

        const result = await this.groupSignatureRepository.delete(signatureId);
        return result && result.count > 0;
    }

    /**
     * [USER ACTION] Menandatangani Dokumen (Finalisasi Tanda Tangan Individu).
     */
    async signDocument(userId, documentId, signatureData, auditData, req = null) {
        const safeUserId = String(userId);

        // 1. Cek Hak Akses
        const signerRequest = await this.groupDocumentSignerRepository.findPendingByUserAndDoc(safeUserId, documentId);
        if (!signerRequest) throw CommonError.Forbidden("Anda tidak terdaftar sebagai penanda tangan atau sudah menandatangani.");

        const document = await this.documentRepository.findByIdSimple(documentId);
        if (!document) throw CommonError.NotFound();

        const currentVersionId = document.currentVersionId;

        // 2. Simpan Tanda Tangan
        const existingSignature = await this.groupSignatureRepository.findBySignerAndVersion(safeUserId, currentVersionId);
        
        const payload = {
            id: signatureData.id,
            userId: safeUserId,
            documentVersionId: currentVersionId,
            status: "final",
            method: signatureData.method || "canvas",
            signatureImageUrl: signatureData.signatureImageUrl,
            positionX: signatureData.positionX,
            positionY: signatureData.positionY,
            pageNumber: signatureData.pageNumber,
            width: signatureData.width || 0,
            height: signatureData.height || 0,
            ipAddress: auditData.ipAddress,
            userAgent: auditData.userAgent,
            signedAt: new Date(),
        };

        const finalSignature = existingSignature 
            ? await this.groupSignatureRepository.update(existingSignature.id, payload)
            : await this.groupSignatureRepository.create(payload);

        // 3. Update Status Signer
        await this.groupDocumentSignerRepository.updateStatusToSigned(documentId, safeUserId, finalSignature.id);

        if (this.auditService) {
            await this.auditService.log("SIGN_DOCUMENT_GROUP", safeUserId, documentId, `User menandatangani dokumen: ${document.title}`, req);
        }

        // 4. Cek Sisa Signer
        const pendingCount = await this.groupDocumentSignerRepository.countPendingSigners(documentId);
        const isReadyToFinalize = pendingCount === 0;

        // 5. Emit Real-time & Notify
        this._emitToGroup(document.groupId, "group_document_update", {
            action: "signature_added",
            documentId,
            actorId: safeUserId,
            isReadyToFinalize,
            remainingSigners: pendingCount,
            message: `Satu tanda tangan ditambahkan. ${isReadyToFinalize ? "Dokumen siap difinalisasi!" : ""}`,
        });

        // 6. Notifikasi via WhatsApp jika sudah siap finalisasi
        if (isReadyToFinalize && this.notificationService) {
            const adminData = await this.groupMemberRepository.findAdminByGroupId(document.groupId);
            if (adminData?.userId) {
                await this.notificationService.notifyAdminReadyToFinalize(
                    adminData.userId, 
                    document.title, 
                    adminData.group?.name || "Grup"
                );
            }
        }

        return {
            ...finalSignature,
            isComplete: false,
            readyToFinalize: isReadyToFinalize,
            remainingSigners: pendingCount,
            message: isReadyToFinalize ? "Seluruh penanda tangan selesai. Menunggu finalisasi Admin." : "Tanda tangan disimpan.",
        };
    }

    /**
     * Helper internal untuk emisi Socket.IO.
     * @private
     */
    _emitToGroup(groupId, event, data) {
        if (this.io && groupId) {
            this.io.to(`group_${groupId}`).emit(event, data);
        }
    }
}