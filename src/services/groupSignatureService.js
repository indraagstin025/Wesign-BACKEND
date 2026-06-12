import CommonError from "../errors/CommonError.js";
import { validateSignatureImageUrl } from "../domain/SignatureValidator.js";
import { metrics } from "../lib/networkReliabilityMetrics.js";
import logger from "../utils/logger.js";

/**
 * @file groupSignatureService.js
 * @description Service untuk manajemen tanda tangan dalam grup (Kolaborasi).
 */
export class GroupSignatureService {
    /**
     * @param {Object} deps - Dependencies via object DI
     * @param {Object} deps.groupSignatureRepository
     * @param {Object} deps.groupDocumentSignerRepository
     * @param {Object} deps.documentRepository
     * @param {Object} deps.versionRepository
     * @param {Object} deps.groupMemberRepository
     * @param {Object} deps.auditService
     * @param {Object} deps.io
     * @param {Object} deps.notificationService
     */
    constructor({
        groupSignatureRepository,
        groupDocumentSignerRepository,
        documentRepository,
        versionRepository,
        groupMemberRepository,
        auditService,
        io,
        notificationService,
    } = {}) {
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
     * [FIX #3] Validasi authoritative:
     *   - User HARUS terdaftar sebagai signer PENDING di dokumen ini.
     *   - Client tidak bisa lagi menentukan `id` signature (backend yang putuskan).
     *   - Dokumen harus dalam status PENDING (bukan DRAFT/COMPLETED).
     */
    async saveDraft(userId, documentId, signatureData) {
        const safeUserId = String(userId);

        // [GS-2] Validasi signatureImageUrl — reject external URL
        this._validateSignatureImageUrl(signatureData.signatureImageUrl);

        const document = await this.documentRepository.findByIdSimple(documentId);
        if (!document) throw CommonError.NotFound("Dokumen tidak ditemukan.");
        if (!document.currentVersionId) {
            throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
        }
        if (document.status !== "pending") {
            throw CommonError.BadRequest("Tanda tangan hanya dapat disimpan untuk dokumen yang sedang menunggu (pending).");
        }

        // [FIX #3] Validasi signer eligibility — user harus pending signer di doc ini.
        const signerRequest = await this.groupDocumentSignerRepository.findPendingByUserAndDoc(safeUserId, documentId);
        if (!signerRequest) {
            throw CommonError.Forbidden("Anda tidak terdaftar sebagai penanda tangan dokumen ini, atau sudah selesai menandatangani.");
        }

        const existingDraft = await this.groupSignatureRepository.findBySignerAndVersion(safeUserId, document.currentVersionId);

        // [FIX #11] JANGAN trust client `signatureData.id`. Pakai existingDraft.id bila ada,
        // selain itu biarkan repo generate UUID baru di create.
        const payload = {
            userId: safeUserId,
            documentVersionId: document.currentVersionId,
            status: "draft",
            method: signatureData.method || "canvas",
            category: signatureData.category || "signing",
            metadata: signatureData.metadata || undefined,
            signatureImageUrl: signatureData.signatureImageUrl,
            positionX: signatureData.positionX,
            positionY: signatureData.positionY,
            pageNumber: signatureData.pageNumber,
            width: signatureData.width || 0,
            height: signatureData.height || 0,
        };

        const result = existingDraft
            ? await this.groupSignatureRepository.update(existingDraft.id, payload)
            : await this.groupSignatureRepository.create(payload);

        // Hubungkan SignerRequest ke ID tanda tangan (sinkronisasi awal).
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
     * [FIX #4] Hanya bisa diubah bila status masih 'draft' (bukan 'final').
     *
     * [REALTIME-PERF] Optimisasi: 1 atomic UPDATE conditional alih-alih
     * SELECT + UPDATE (2 round-trip ke DB). Where clause include guard
     * status='draft' + signerId=userId, jadi:
     *   - Bila signature tidak ada / status final / bukan owner → 0 row updated
     *   - Bila valid → 1 row updated
     *
     * Saving: ~50ms RTT DB query per drop/resize. Dengan banyak drag,
     * ini bisa jadi 100ms+ per gerakan jadi worth dioptimasi.
     */
    async updateDraftPosition(userId, signatureId, positionData) {
        const result = await this.groupSignatureRepository.updateConditional({
            id: signatureId,
            signerId: String(userId),
            requireStatus: 'draft',
            data: {
                positionX: positionData.positionX,
                positionY: positionData.positionY,
                width: positionData.width,
                height: positionData.height,
                pageNumber: positionData.pageNumber,
            },
        });

        // [REALTIME-PERF] Distinguishable error: kita hanya tahu update gagal,
        // tidak tahu reason exact (not found vs final vs forbidden). Untuk
        // hot path drag/resize, error klasifikasi tidak critical — UX
        // recovery sama: rollback state, retry, atau abaikan. Klien tinggal
        // gunakan code 400 generic untuk re-fetch state kalau perlu.
        if (result.count === 0) {
            // Lookup minimal untuk klasifikasi error (cold path, hanya saat error).
            const existing = await this.groupSignatureRepository.findOwnershipById(signatureId);
            if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
            if (String(existing.signerId) !== String(userId)) {
                throw CommonError.Forbidden("Anda tidak memiliki izin mengubah posisi tanda tangan ini.");
            }
            if (existing.status !== "draft") {
                throw CommonError.BadRequest("Tanda tangan final tidak dapat diubah posisinya.");
            }
            throw CommonError.BadRequest("Update posisi gagal — silakan refresh halaman.");
        }

        // Sukses — return minimal payload (caller controller hanya kirim 200 OK)
        return { id: signatureId, ...positionData };
    }

    /**
     * [DELETE] Hapus Draft Group.
     * [FIX #4] Hanya draft yang boleh dihapus; signature 'final' bagian dari audit trail.
     */
    async deleteDraft(userId, signatureId) {
        // [BE-17] Light variant — hanya butuh signerId untuk authorization.
        const existing = await this.groupSignatureRepository.findOwnershipById(signatureId);
        if (!existing) throw CommonError.NotFound("Draft tanda tangan tidak ditemukan.");
        if (String(existing.signerId) !== String(userId)) {
            throw CommonError.Forbidden("Anda tidak memiliki izin menghapus tanda tangan ini.");
        }
        if (existing.status !== "draft") {
            throw CommonError.BadRequest("Tanda tangan final tidak dapat dihapus.");
        }

        const result = await this.groupSignatureRepository.delete(signatureId);
        return result && result.count > 0;
    }

    /**
     * [USER ACTION] Menandatangani Dokumen (Finalisasi Tanda Tangan Individu).
     * [FIX #8]  Validasi document status PENDING & memiliki currentVersion.
     * [FIX #10] Reset `accessCode` agar tidak terbawa dari draft.
     * [FIX #11] Tidak trust client `signatureData.id` — pakai existingSignature.id atau biarkan auto.
     *
     * [H-1] Race condition pendingCount: 2 user concurrent → keduanya count == 0 →
     *   keduanya emit `isReadyToFinalize: true` → admin dapat notif ganda.
     *   Solusi: SELECT FOR UPDATE row Document sebagai serialization point —
     *   tx kedua akan menunggu sampai tx pertama commit. Hanya tx terakhir
     *   yang lihat `pending == 0` dan akan flag `shouldNotify = true`.
     *
     * [H-2] Atomicity: signature save + status signer update + count pending
     *   harus dalam satu transaksi. Bila salah satu gagal, rollback semua.
     *   Audit log + notifikasi tetap di luar tx (best-effort, side-effect external).
     */
    async signDocument(userId, documentId, signatureData, auditData, req = null) {
        const safeUserId = String(userId);

        // [GS-2] Validasi signatureImageUrl — reject external URL
        this._validateSignatureImageUrl(signatureData.signatureImageUrl);

        // 1. Cek Hak Akses (signer eligible & belum SIGNED).
        const access = await this._resolvePendingGroupSignerOrRetry(safeUserId, documentId);
        if (access.alreadySignedResponse) return access.alreadySignedResponse;

        const document = await this.documentRepository.findByIdSimple(documentId);
        this._assertGroupDocumentSignable(document);

        const currentVersionId = document.currentVersionId;

        // 2-4. Atomic transaction: simpan signature, update status signer, hitung sisa pending.
        // [H-1] SELECT FOR UPDATE pada Document row sebagai serialization point untuk
        //   mencegah race count antar concurrent signer.
        // [H-2] Bila salah satu step gagal, rollback semua.
        const existingSignature = await this.groupSignatureRepository.findBySignerAndVersion(safeUserId, currentVersionId);

        const payload = {
            userId: safeUserId,
            documentVersionId: currentVersionId,
            status: "final",
            method: signatureData.method || "canvas",
            category: signatureData.category || "signing",
            metadata: signatureData.metadata || undefined,
            signatureImageUrl: signatureData.signatureImageUrl,
            positionX: signatureData.positionX,
            positionY: signatureData.positionY,
            pageNumber: signatureData.pageNumber,
            width: signatureData.width || 0,
            height: signatureData.height || 0,
            ipAddress: auditData.ipAddress,
            userAgent: auditData.userAgent,
            // [FIX #10] Reset accessCode draft. accessCode resmi diisi ulang saat finalize PDF (oleh pdfService).
            accessCode: null,
            signedAt: new Date(),
        };

        const { finalSignature, pendingCount } = await this.groupSignatureRepository.signWithTransaction({
            documentId,
            userId: safeUserId,
            existingSignatureId: existingSignature?.id || null,
            payload,
        });

        const isReadyToFinalize = pendingCount === 0;

        // 5. Audit log (di luar tx — best-effort)
        if (this.auditService) {
            await this.auditService.log("SIGN_DOCUMENT_GROUP", safeUserId, documentId, `User menandatangani dokumen: ${document.title}`, req);
        }

        // 6. Emit Real-time
        this._emitToGroup(document.groupId, "group_document_update", {
            action: "signature_added",
            documentId,
            actorId: safeUserId,
            isReadyToFinalize,
            remainingSigners: pendingCount,
            message: `Satu tanda tangan ditambahkan. ${isReadyToFinalize ? "Dokumen siap difinalisasi!" : ""}`,
        });

        // 7. Notifikasi admin grup jika sudah siap finalisasi (best-effort, parallel).
        if (isReadyToFinalize) {
            await this._notifyAdminsReadyToFinalize(document);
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
     * @private
     * Cari signer pending. Bila tidak ada, deteksi retry idempotent (signer
     * sudah SIGNED dengan signature final) atau lempar Forbidden.
     *
     * @returns {Promise<{signerRequest: object}|{alreadySignedResponse: object}>}
     */
    async _resolvePendingGroupSignerOrRetry(safeUserId, documentId) {
        const signerRequest = await this.groupDocumentSignerRepository.findPendingByUserAndDoc(safeUserId, documentId);
        if (signerRequest) return { signerRequest };

        const existingRequest = await this.groupDocumentSignerRepository.findByUserAndDoc(safeUserId, documentId);
        const existingSignature = existingRequest?.signatureGroup;

        if (existingRequest?.status === "SIGNED" && existingSignature?.status === "final") {
            const pendingCount = await this.groupDocumentSignerRepository.countPendingSigners(documentId);

            logger.info(`[groupSignatureService] Group signer retry resolved as already signed: document=${documentId} user=${safeUserId}`);
            metrics.incr("group_sign.already_signed", { documentId, userId: safeUserId });

            return { alreadySignedResponse: this._buildAlreadySignedGroupResponse(existingSignature, pendingCount) };
        }

        throw CommonError.Forbidden("Anda tidak terdaftar sebagai penanda tangan atau sudah menandatangani.");
    }

    /**
     * @private
     * Bangun response retry untuk signer yang sudah menandatangani (final).
     */
    _buildAlreadySignedGroupResponse(existingSignature, pendingCount) {
        const isReadyToFinalize = pendingCount === 0;
        return {
            ...existingSignature,
            isComplete: false,
            readyToFinalize: isReadyToFinalize,
            remainingSigners: pendingCount,
            alreadySigned: true,
            message: isReadyToFinalize ? "Tanda tangan sudah tersimpan. Menunggu finalisasi Admin." : "Tanda tangan sudah tersimpan.",
        };
    }

    /**
     * @private
     * Validasi state dokumen sebelum bisa ditandatangani.
     */
    _assertGroupDocumentSignable(document) {
        if (!document) throw CommonError.NotFound();
        // [FIX #8] Validasi document state.
        if (!document.currentVersionId) {
            throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
        }
        if (document.status !== "pending") {
            throw CommonError.BadRequest("Dokumen tidak dalam status pending — tidak bisa ditandatangani.");
        }
    }

    /**
     * @private
     * Notifikasi via WhatsApp ke SEMUA admin grup saat dokumen siap finalisasi.
     * [M-6] Sebelumnya hanya 1 admin (findAdminByGroupId pertama). Sekarang
     *   loop semua admin agar grup dengan multi-admin tidak "kehilangan" notif.
     * [BE-7] Sebelumnya `for...of` dengan `await` sequential — admin grup
     *   besar (10+ admin) bisa block signing flow 10-15 detik karena
     *   WhatsApp API call ~500ms-2s per admin. Sekarang `Promise.allSettled`
     *   parallel — semua kirim bersamaan, gagal salah satu tidak gagalkan
     *   yang lain.
     */
    async _notifyAdminsReadyToFinalize(document) {
        if (!this.notificationService) return;

        const admins = await this.groupMemberRepository.findAllAdminsByGroupId(document.groupId);
        if (admins.length === 0) {
            logger.warn(`[groupSignatureService] Tidak ada admin grup ${document.groupId} untuk dinotifikasi.`);
        }
        const results = await Promise.allSettled(
            admins.map((admin) =>
                this.notificationService.notifyAdminReadyToFinalize(
                    admin.userId,
                    document.title,
                    admin.group?.name || "Grup"
                )
            )
        );
        // Log gagal individual — tidak block flow signing
        results.forEach((r, idx) => {
            if (r.status === "rejected") {
                logger.warn(`[groupSignatureService] Gagal notify admin ${admins[idx].userId}: ${r.reason?.message || r.reason}`);
            }
        });
    }

    /**
     * Helper internal untuk emisi Socket.IO.
     * @private
     */
    _emitToGroup(groupId, event, data) {
        if (!this.io || !groupId) return;
        try {
            this.io.to(`group_${groupId}`).emit(event, data);
        } catch (err) {
            logger.warn(`[groupSignatureService] emit gagal group=${groupId} event=${event}: ${err?.message || err}`);
        }
    }

    /**
     * [GS-2, L-1] Validasi signatureImageUrl — delegasi ke helper terpusat.
     * Mencegah XSS via SVG external atau tracking pixel. Allow https untuk
     * Backblaze signed URL saved assets.
     * @private
     */
    _validateSignatureImageUrl(url) {
        return validateSignatureImageUrl(url, { allowHttps: true });
    }

    /**
     * [BARU] Menolak dokumen.
     * - Admin grup: bisa reject langsung (bekukan dokumen) tanpa perlu jadi signer.
     * - Signer PENDING: reject sebagai individu + bekukan dokumen.
     * Setelah reject, status dokumen → DRAFT → semua signer lain tidak bisa sign.
     */
    async rejectDocument(userId, documentId, reason = null) {
        const safeUserId = String(userId);

        // 1. Cek document state
        const document = await this.documentRepository.findByIdSimple(documentId);
        if (!document) throw CommonError.NotFound("Dokumen tidak ditemukan.");
        if (document.status !== "pending") {
            throw CommonError.BadRequest("Dokumen tidak dalam status pending — tidak bisa ditolak.");
        }

        // 2. HANYA admin grup yang boleh reject
        if (!document.groupId) {
            throw CommonError.BadRequest("Dokumen ini bukan dokumen grup.");
        }
        const member = await this.groupMemberRepository.findByGroupAndUser(document.groupId, safeUserId);
        if (!member || member.role !== "admin_group") {
            throw CommonError.Forbidden("Hanya admin grup yang dapat menolak dokumen.");
        }

        // 3. Jika admin juga signer, update status signer-nya
        const adminSignerRequest = await this.groupDocumentSignerRepository.findPendingByUserAndDoc(safeUserId, documentId);
        if (adminSignerRequest) {
            await this.groupDocumentSignerRepository.updateStatusToRejected(documentId, safeUserId, reason);
            await this.groupSignatureRepository.deleteDrafts(documentId, safeUserId);
        }

        // 4. Bekukan dokumen → DRAFT
        await this.documentRepository.update(documentId, { status: "draft" });

        // 5. Emit realtime
        this._emitToGroup(document.groupId, "group_document_update", {
            action: "signature_rejected",
            documentId,
            actorId: safeUserId,
            reason: reason || null,
            message: "Admin telah menolak dokumen. Proses tanda tangan dihentikan.",
        });

        return {
            message: "Dokumen ditolak. Proses tanda tangan dihentikan.",
            documentId,
            reason,
        };
    }
}
