import CommonError from "../errors/CommonError.js";
import { getRedisClient } from "../config/redisClient.js";
import crypto from "crypto";

// ✅ Redis Key Prefix & TTL
const REDIS_DRAFT_PREFIX = "draft_sig:";     // draft_sig:<documentId>:<userId>
const DRAFT_TTL = 24 * 60 * 60;              // 24 Jam (auto-cleanup)

/**
 * @file groupSignatureService.js
 * @description Service untuk manajemen tanda tangan dalam grup (Kolaborasi).
 * ✅ Draft disimpan di Redis, hanya data final yang masuk PostgreSQL.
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

    // =============================================
    // ✅ REDIS HELPERS UNTUK DRAFT SIGNATURES
    // =============================================

    /**
     * Membuat Redis key unik per user per dokumen.
     */
    _draftKey(documentId, userId) {
        return `${REDIS_DRAFT_PREFIX}${documentId}:${userId}`;
    }

    /**
     * Menyimpan draft tanda tangan ke Redis.
     */
    async _saveDraftToRedis(documentId, userId, draftData) {
        const redis = getRedisClient();
        if (!redis) return null;
        const key = this._draftKey(documentId, userId);
        await redis.setEx(key, DRAFT_TTL, JSON.stringify(draftData));
        return draftData;
    }

    /**
     * Mengambil draft tanda tangan dari Redis.
     */
    async _getDraftFromRedis(documentId, userId) {
        const redis = getRedisClient();
        if (!redis) return null;
        const raw = await redis.get(this._draftKey(documentId, userId));
        return raw ? JSON.parse(raw) : null;
    }

    /**
     * Menghapus draft tanda tangan dari Redis.
     */
    async _deleteDraftFromRedis(documentId, userId) {
        const redis = getRedisClient();
        if (!redis) return;
        await redis.del(this._draftKey(documentId, userId));
    }

    /**
     * Mencari draft berdasarkan signatureId (scan semua keys milik user).
     * Digunakan oleh updateDraftPosition dan deleteDraft yang hanya menerima signatureId.
     */
    async _findDraftBySignatureId(userId, signatureId) {
        const redis = getRedisClient();
        if (!redis) return null;
        const pattern = `${REDIS_DRAFT_PREFIX}*:${userId}`;
        const keys = await redis.keys(pattern);

        for (const key of keys) {
            const raw = await redis.get(key);
            if (raw) {
                const draft = JSON.parse(raw);
                if (draft.id === signatureId) {
                    return { key, draft };
                }
            }
        }
        return null;
    }

    // =============================================
    // ✅ MAIN METHODS
    // =============================================

    /**
     * [DRAFT] Menyimpan Draft Tanda Tangan Group.
     * ✅ HYBRID: Simpan ke PostgreSQL (agar terlihat oleh user lain saat page load)
     *           + Cache ke Redis (agar updateDraftPosition cepat tanpa query DB).
     */
    async saveDraft(userId, documentId, signatureData) {
        const safeUserId = String(userId);

        const document = await this.documentRepository.findByIdSimple(documentId);
        if (!document) throw CommonError.NotFound("Dokumen tidak ditemukan.");

        // Cek apakah sudah ada draft di PostgreSQL
        const existingDraft = await this.groupSignatureRepository.findBySignerAndVersion(safeUserId, document.currentVersionId);

        const payload = {
            id: existingDraft?.id || signatureData.id,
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

        // 1. ✅ Simpan ke PostgreSQL (agar User B bisa melihat saat load halaman)
        let result;
        if (existingDraft) {
            result = await this.groupSignatureRepository.update(existingDraft.id, payload);
        } else {
            try {
                result = await this.groupSignatureRepository.create(payload);
            } catch (err) {
                // Handle unique constraint violation (P2002) jika 2 request bersamaan
                if (err.code === 'P2002') {
                    const existing = await this.groupSignatureRepository.findBySignerAndVersion(safeUserId, document.currentVersionId);
                    if (existing) result = await this.groupSignatureRepository.update(existing.id, payload);
                    else throw err;
                } else {
                    throw err;
                }
            }
        }

        // Hubungkan SignerRequest ke ID tanda tangan ini
        await this.groupDocumentSignerRepository.updateSignatureId(documentId, safeUserId, result.id);

        // 2. ✅ Cache ke Redis (agar updateDraftPosition bisa lookup cepat)
        const redisDraft = {
            ...result,
            documentId: documentId,
        };
        await this._saveDraftToRedis(documentId, safeUserId, redisDraft);

        this._emitToGroup(document.groupId, "group_document_update", {
            action: "draft_saved",
            documentId,
            userId: safeUserId,
        });

        return result;
    }

    /**
     * [UPDATE POSITION] Update posisi draft group di Redis + PostgreSQL.
     */
    async updateDraftPosition(userId, signatureId, positionData) {
        const safeUserId = String(userId);

        // Bersihkan data — hanya update field yang dikirim
        const updateFields = {};
        if (positionData.positionX !== undefined) updateFields.positionX = positionData.positionX;
        if (positionData.positionY !== undefined) updateFields.positionY = positionData.positionY;
        if (positionData.width !== undefined) updateFields.width = positionData.width;
        if (positionData.height !== undefined) updateFields.height = positionData.height;
        if (positionData.pageNumber !== undefined) updateFields.pageNumber = positionData.pageNumber;

        // ✅ Cari draft di Redis berdasarkan signatureId
        const found = await this._findDraftBySignatureId(safeUserId, signatureId);

        if (found) {
            // 1. Update Redis (untuk akses cepat)
            const updatedDraft = {
                ...found.draft,
                ...updateFields,
                updatedAt: new Date().toISOString(),
            };
            await this._saveDraftToRedis(found.draft.documentId, safeUserId, updatedDraft);

            // 2. ✅ Juga update PostgreSQL (agar posisi konsisten setelah refresh)
            try {
                await this.groupSignatureRepository.update(signatureId, updateFields);
            } catch (err) {
                console.error('[updateDraftPosition] PostgreSQL sync gagal (non-critical):', err.message);
            }

            return updatedDraft;
        }

        // Fallback: Langsung update PostgreSQL
        const existing = await this.groupSignatureRepository.findById(signatureId);
        if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
        if (String(existing.signerId) !== safeUserId) {
            throw CommonError.Forbidden("Anda tidak memiliki izin mengubah posisi tanda tangan ini.");
        }
        const updated = await this.groupSignatureRepository.update(signatureId, updateFields);
        return updated;
    }

    /**
     * [DELETE] Hapus Draft Group dari Redis + PostgreSQL.
     */
    async deleteDraft(userId, signatureId) {
        const safeUserId = String(userId);

        // 1. Hapus dari Redis (jika ada)
        const redis = getRedisClient();
        if (redis) {
            const found = await this._findDraftBySignatureId(safeUserId, signatureId);
            if (found) {
                await redis.del(found.key);
            }
        }

        // 2. Hapus dari PostgreSQL
        const existing = await this.groupSignatureRepository.findById(signatureId);
        if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
        if (String(existing.signerId) !== safeUserId) {
            throw CommonError.Forbidden("Anda tidak memiliki izin menghapus tanda tangan ini.");
        }
        const result = await this.groupSignatureRepository.delete(signatureId);
        return result && result.count > 0;
    }

    /**
     * [USER ACTION] Menandatangani Dokumen (Finalisasi Tanda Tangan Individu).
     * ✅ Mengambil draft dari Redis → Simpan permanen ke PostgreSQL → Hapus draft dari Redis.
     */
    async signDocument(userId, documentId, signatureData, auditData, req = null) {
        const safeUserId = String(userId);

        // 1. Cek Hak Akses
        const signerRequest = await this.groupDocumentSignerRepository.findPendingByUserAndDoc(safeUserId, documentId);
        if (!signerRequest) throw CommonError.Forbidden("Anda tidak terdaftar sebagai penanda tangan atau sudah menandatangani.");

        const document = await this.documentRepository.findByIdSimple(documentId);
        if (!document) throw CommonError.NotFound();

        const currentVersionId = document.currentVersionId;

        // 2. ✅ Ambil koordinat terakhir dari Redis (posisi drag terbaru)
        const redisDraft = await this._getDraftFromRedis(documentId, safeUserId);

        // Selalu cek PostgreSQL (draft pasti ada di sana dari saveDraft)
        const existingSignature = await this.groupSignatureRepository.findBySignerAndVersion(safeUserId, currentVersionId);

        // [FIX #3.9] Jangan izinkan overwrite jika tanda tangan sudah 'final'
        if (existingSignature && existingSignature.status === 'final') {
            throw CommonError.Forbidden("Tanda tangan Anda sudah dikunci dan tidak dapat diubah.");
        }
        
        // Gabungkan data: Redis draft punya posisi terdrag terbaru, signatureData dari frontend
        const redisDraftParsed = redisDraft ? (typeof redisDraft === 'string' ? JSON.parse(redisDraft) : redisDraft) : null;
        const mergedData = {
            ...(existingSignature || {}),
            ...(redisDraftParsed || {}),
            ...signatureData,
        };

        const payload = {
            id: mergedData.id || signatureData.id,
            userId: safeUserId,
            documentVersionId: currentVersionId,
            status: "final",
            method: mergedData.method || "canvas",
            signatureImageUrl: mergedData.signatureImageUrl,
            positionX: mergedData.positionX,
            positionY: mergedData.positionY,
            pageNumber: mergedData.pageNumber,
            width: mergedData.width || 0,
            height: mergedData.height || 0,
            ipAddress: auditData.ipAddress,
            userAgent: auditData.userAgent,
            signedAt: new Date(),
        };

        // 3. ✅ Update ke PostgreSQL (status: draft → final)
        const finalSignature = existingSignature 
            ? await this.groupSignatureRepository.update(existingSignature.id, payload)
            : await this.groupSignatureRepository.create(payload);

        // 4. Update Status Signer
        await this.groupDocumentSignerRepository.updateStatusToSigned(documentId, safeUserId, finalSignature.id);

        // 5. ✅ Hapus draft dari Redis (sudah tidak diperlukan lagi)
        await this._deleteDraftFromRedis(documentId, safeUserId);

        if (this.auditService) {
            await this.auditService.log("SIGN_DOCUMENT_GROUP", safeUserId, documentId, `User menandatangani dokumen: ${document.title}`, req);
        }

        // 6. Cek Sisa Signer
        const pendingCount = await this.groupDocumentSignerRepository.countPendingSigners(documentId);
        const isReadyToFinalize = pendingCount === 0;

        // 7. Emit Real-time & Notify
        this._emitToGroup(document.groupId, "group_document_update", {
            action: "signature_added",
            documentId,
            actorId: safeUserId,
            isReadyToFinalize,
            remainingSigners: pendingCount,
            message: `Satu tanda tangan ditambahkan. ${isReadyToFinalize ? "Dokumen siap difinalisasi!" : ""}`,
        });

        // 8. Notifikasi via WhatsApp jika sudah siap finalisasi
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