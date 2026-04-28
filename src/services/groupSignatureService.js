import CommonError from "../errors/CommonError.js";
import redisClient, { safeCache } from "../config/redisClient.js";

/**
 * @file groupSignatureService.js
 * @description Service untuk manajemen tanda tangan dalam grup (Kolaborasi).
 *
 * Performance: Layer Redis dipakai untuk fast-path draft (drag & resize
 * realtime) agar latency PATCH position turun dari ~1s (Postgres + JOIN)
 * menjadi <50ms (Redis read+write + fire-and-forget PG sync).
 *
 * Skema key cache:
 *   - `draft_sig:${documentId}:${userId}` → payload draft (JSON)
 *   - `draft_idx:${signatureId}`          → reverse index { documentId, userId }
 *
 * Reverse index `draft_idx:` menggantikan `redis.keys()` scan O(N) di Upstash
 * — lookup by signatureId menjadi O(1).
 */

const DRAFT_TTL_SECONDS = 24 * 60 * 60; // 24 jam

const draftKey = (documentId, userId) => `draft_sig:${documentId}:${userId}`;
const draftIdxKey = (signatureId) => `draft_idx:${signatureId}`;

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
     * @param {Object} [redis] - Optional Redis client (default: shared singleton).
     */
    constructor(
        groupSignatureRepository,
        groupDocumentSignerRepository,
        documentRepository,
        versionRepository,
        groupMemberRepository,
        auditService,
        io,
        notificationService,
        redis = redisClient
    ) {
        this.groupSignatureRepository = groupSignatureRepository;
        this.groupDocumentSignerRepository = groupDocumentSignerRepository;
        this.documentRepository = documentRepository;
        this.versionRepository = versionRepository;
        this.groupMemberRepository = groupMemberRepository;
        this.auditService = auditService;
        this.io = io;
        this.notificationService = notificationService;
        this.redis = redis;
    }

    /**
     * Simpan draft ke Redis sekaligus tulis reverse index.
     * @private
     */
    async _saveDraftToRedis(documentId, userId, draft) {
        if (!this.redis || !draft || !draft.id) return;
        const payload = JSON.stringify(draft);
        const idxPayload = JSON.stringify({ documentId, userId });
        await safeCache(async () => {
            await Promise.all([
                this.redis.setEx(draftKey(documentId, userId), DRAFT_TTL_SECONDS, payload),
                this.redis.setEx(draftIdxKey(draft.id), DRAFT_TTL_SECONDS, idxPayload),
            ]);
        }, undefined);
    }

    /**
     * Temukan draft berdasarkan signatureId via reverse index.
     * Mengembalikan `{ key, documentId, userId, draft }` atau null jika miss.
     * @private
     */
    async _findDraftBySignatureId(signatureId) {
        if (!this.redis || !signatureId) return null;

        return safeCache(async () => {
            const idxRaw = await this.redis.get(draftIdxKey(signatureId));
            if (!idxRaw) return null;

            let idx;
            try {
                idx = JSON.parse(idxRaw);
            } catch {
                return null;
            }
            const { documentId, userId } = idx || {};
            if (!documentId || !userId) return null;

            const key = draftKey(documentId, userId);
            const draftRaw = await this.redis.get(key);
            if (!draftRaw) return null;

            try {
                return { key, documentId, userId, draft: JSON.parse(draftRaw) };
            } catch {
                return null;
            }
        }, null);
    }

    /**
     * Hapus draft + index dari Redis (idempotent).
     * @private
     */
    async _invalidateDraftRedis({ documentId, userId, signatureId }) {
        if (!this.redis) return;
        await safeCache(async () => {
            const ops = [];
            if (documentId && userId) ops.push(this.redis.del(draftKey(documentId, userId)));
            if (signatureId) ops.push(this.redis.del(draftIdxKey(signatureId)));
            if (ops.length) await Promise.all(ops);
        }, undefined);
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

        // ✅ Cache draft + reverse index untuk fast-path drag/resize berikutnya.
        await this._saveDraftToRedis(documentId, safeUserId, {
            id: result.id,
            documentId,
            userId: safeUserId,
            documentVersionId: document.currentVersionId,
            status: result.status || "draft",
            method: payload.method,
            signatureImageUrl: payload.signatureImageUrl,
            positionX: payload.positionX,
            positionY: payload.positionY,
            pageNumber: payload.pageNumber,
            width: payload.width,
            height: payload.height,
        });

        this._emitToGroup(document.groupId, "group_document_update", {
            action: "draft_saved",
            documentId,
            userId: safeUserId,
        });

        return result;
    }

    /**
     * [UPDATE POSITION] Update posisi draft group (Drag/Resize).
     *
     * Fast-path: Redis hit → verifikasi ownership terhadap cached draft, tulis
     * Redis sync, lalu PG update fire-and-forget (eventual consistency).
     * Fallback: Redis miss → jalan sinkron ke PG seperti semula.
     */
    async updateDraftPosition(userId, signatureId, positionData) {
        const safeUserId = String(userId);

        const updateFields = {
            positionX: positionData.positionX,
            positionY: positionData.positionY,
            width: positionData.width,
            height: positionData.height,
            pageNumber: positionData.pageNumber,
        };

        // --- FAST PATH: Redis ---
        const cached = await this._findDraftBySignatureId(signatureId);
        if (cached) {
            if (String(cached.userId) !== safeUserId) {
                throw CommonError.Forbidden("Anda tidak memiliki izin mengubah posisi tanda tangan ini.");
            }

            const merged = {
                ...cached.draft,
                positionX: updateFields.positionX !== undefined ? updateFields.positionX : cached.draft.positionX,
                positionY: updateFields.positionY !== undefined ? updateFields.positionY : cached.draft.positionY,
                width: updateFields.width !== undefined ? updateFields.width : cached.draft.width,
                height: updateFields.height !== undefined ? updateFields.height : cached.draft.height,
                pageNumber: updateFields.pageNumber !== undefined ? updateFields.pageNumber : cached.draft.pageNumber,
            };

            // Redis = sync (real-time requirement)
            await this._saveDraftToRedis(cached.documentId, cached.userId, merged);

            // PG = async (eventual consistency aman untuk drag — final state pasti
            // di-flush saat finalisasi/signDocument).
            const repo = this.groupSignatureRepository;
            const pgUpdate = typeof repo.updatePositionOnly === "function"
                ? repo.updatePositionOnly(signatureId, updateFields)
                : repo.update(signatureId, updateFields);

            Promise.resolve(pgUpdate).catch((err) => {
                console.error("[updateDraftPosition] PG sync failed:", err?.message || err);
            });

            return merged;
        }

        // --- FALLBACK PATH: Postgres ---
        const existing = await this.groupSignatureRepository.findById(signatureId);
        if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
        if (String(existing.signerId) !== safeUserId) {
            throw CommonError.Forbidden("Anda tidak memiliki izin mengubah posisi tanda tangan ini.");
        }

        const repo = this.groupSignatureRepository;
        const updated = typeof repo.updatePositionOnly === "function"
            ? await repo.updatePositionOnly(signatureId, updateFields)
            : await repo.update(signatureId, updateFields);

        // Hangatkan cache untuk panggilan berikutnya (dengan documentId via documentVersion → document).
        const documentId = existing?.documentVersion?.documentId || existing?.documentVersion?.document?.id;
        if (documentId && updated) {
            await this._saveDraftToRedis(documentId, safeUserId, {
                id: updated.id || signatureId,
                documentId,
                userId: safeUserId,
                documentVersionId: existing.documentVersionId,
                status: updated.status || existing.status || "draft",
                method: updated.method || existing.method,
                signatureImageUrl: updated.signatureImageUrl || existing.signatureImageUrl,
                positionX: updated.positionX,
                positionY: updated.positionY,
                pageNumber: updated.pageNumber,
                width: updated.width,
                height: updated.height,
            });
        }

        return updated;
    }

    /**
     * [DELETE] Hapus Draft Group.
     */
    async deleteDraft(userId, signatureId) {
        // ✅ Security: Verifikasi kepemilikan draft (cek Redis dulu, fallback ke PG)
        const cached = await this._findDraftBySignatureId(signatureId);
        let documentId;

        if (cached) {
            if (String(cached.userId) !== String(userId)) {
                throw CommonError.Forbidden("Anda tidak memiliki izin menghapus tanda tangan ini.");
            }
            documentId = cached.documentId;
        } else {
            const existing = await this.groupSignatureRepository.findById(signatureId);
            if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
            if (String(existing.signerId) !== String(userId)) {
                throw CommonError.Forbidden("Anda tidak memiliki izin menghapus tanda tangan ini.");
            }
            documentId = existing?.documentVersion?.documentId || existing?.documentVersion?.document?.id;
        }

        const result = await this.groupSignatureRepository.delete(signatureId);

        await this._invalidateDraftRedis({ documentId, userId: String(userId), signatureId });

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

        // ✅ Setelah final, draft cache tidak relevan lagi.
        await this._invalidateDraftRedis({
            documentId,
            userId: safeUserId,
            signatureId: finalSignature.id,
        });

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
