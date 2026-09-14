import GroupSignatureRepository from "../interface/GroupSignatureRepository.js";
import CommonError from "../../errors/CommonError.js";
import { normalizeSignatureStatus } from "../../config/constants.js";

export class PrismaGroupSignatureRepository extends GroupSignatureRepository {
    constructor(prisma) {
    super();
        this.prisma = prisma;
    }

    /**
     * [CREATE] Group Signature
     * [FIXED] Menambahkan penyimpanan ipAddress, userAgent, dan accessCode
     */
    async create(data) {
        const { id, documentVersionId, userId, ...rest } = data;

        // Validasi method — 'signature' dari frontend di-map ke 'canvas'
        let method = rest.method || "canvas";
        if (method === 'signature') method = 'canvas';
        const VALID_METHODS = ['canvas', 'typed', 'upload', 'qrcode', 'initial', 'stamp', 'text', 'date'];
        if (!VALID_METHODS.includes(method)) method = 'canvas';

        const status = normalizeSignatureStatus(rest.status || (rest.signedAt ? "SIGNED" : "DRAFT"));
        const signedAt = rest.signedAt !== undefined
            ? rest.signedAt
            : (status === "SIGNED" ? new Date() : null);

        return this.prisma.signatureGroup.create({
            data: {
                id: id,
                documentVersion: { connect: { id: documentVersionId } },
                signer: { connect: { id: userId } },

                // Data Visual
                pageNumber: rest.pageNumber,
                positionX: parseFloat(rest.positionX),
                positionY: parseFloat(rest.positionY),
                width: parseFloat(rest.width || 0),
                height: parseFloat(rest.height || 0),
                signatureImageUrl: rest.signatureImageUrl || "",
                storageKey: rest.storageKey || null,
                consentText: rest.consentText || null,
                consentTimestamp: rest.consentTimestamp ? new Date(rest.consentTimestamp) : null,
                signerPublicKey: rest.signerPublicKey || null,
                method,
                category: rest.category || "signing",
                metadata: rest.metadata || undefined,
                status,

                // [FIX] Data Audit & Security (PENTING)
                ipAddress: rest.ipAddress || null,
                userAgent: rest.userAgent || null,
                accessCode: rest.accessCode || null,

                // PP 71/2019: signedAt diisi saat ditandatangani, null saat draft
                signedAt,
            },
            include: {
                signer: { select: { id: true, name: true, email: true } },
            },
        });
    }

    /**
     * [READ] Find One by ID — heavy include untuk caller yang butuh full
     *   signer + documentVersion.document.owner (mis. background processing).
     *
     * **Note:** Untuk authorization check yang hanya butuh `signerId`, pakai
     *   `findOwnershipById(id)` (light) — saving full user + document fetch.
     *   Untuk verification flow, pakai `findByIdForVerification(id)`.
     */
    async findById(id) {
        return this.prisma.signatureGroup.findUnique({
            where: { id },
            include: {
                signer: true,
                documentVersion: {
                    include: {
                        document: {
                            include: {
                                owner: true // ✅ Include document owner for verification
                            }
                        }
                    }
                },
            },
        });
    }

    /**
     * [BE-17] Light variant — hanya select field yang dibutuhkan untuk
     *   authorization / ownership check. Hindari heavy include `signer:true`
     *   (full user row dengan password, refreshToken, dll) bila caller hanya
     *   butuh tahu siapa pemilik signature.
     *
     * Caller saat ini: `groupSignatureService.updateDraftPosition` &
     *   `deleteDraft` — mereka hanya cek `signerId === userId`.
     *
     * @param {string} id
     */
    async findOwnershipById(id) {
        return this.prisma.signatureGroup.findUnique({
            where: { id },
            select: {
                id: true,
                signerId: true,
                documentVersionId: true,
                status: true,
            },
        });
    }

    /**
     * [REALTIME-PERF] Atomic conditional UPDATE untuk hot path drag/resize.
     *
     * Sebelumnya `updateDraftPosition` di service: SELECT (auth check) +
     * UPDATE (apply position) = 2 round-trip DB → ~100ms. Di Railway US
     * dengan user Indonesia, ini noticeable per drop event.
     *
     * Sekarang: 1 UPDATE dengan WHERE include guard signerId + status.
     * Postgres lakukan check di plan execution (sub-millisecond di-row level).
     * Saving 1 round-trip → ~50ms tiap drop.
     *
     * @param {object} params
     * @param {string} params.id - Signature ID
     * @param {string} params.signerId - User ID (untuk ownership guard)
     * @param {string} params.requireStatus - Status guard ("draft" untuk drag/resize)
     * @param {object} params.data - Field yang di-update (positionX, positionY, width, height, pageNumber)
     * @returns {Promise<{count: number}>} count = 1 kalau sukses, 0 kalau guard fail
     */
    async updateConditional({ id, signerId, requireStatus, data }) {
        const cleanData = {};
        // Whitelist field yang boleh di-update via conditional path
        if (data.positionX !== undefined) cleanData.positionX = data.positionX;
        if (data.positionY !== undefined) cleanData.positionY = data.positionY;
        if (data.width !== undefined) cleanData.width = data.width;
        if (data.height !== undefined) cleanData.height = data.height;
        if (data.pageNumber !== undefined) cleanData.pageNumber = data.pageNumber;

        const normalizedRequireStatus = requireStatus ? normalizeSignatureStatus(requireStatus) : undefined;

        return this.prisma.signatureGroup.updateMany({
            where: {
                id,
                signerId,
                ...(normalizedRequireStatus ? { status: normalizedRequireStatus } : {}),
            },
            data: cleanData,
        });
    }

    /**
     * [M-9] Light variant findById khusus VerificationService.
     *
     * Hanya select field yang dibutuhkan oleh `_formatVerificationMetadata` —
     * tanpa heavy include `signer` (full user) atau `documentVersion.document.owner`.
     * Mengurangi payload saat verifikasi banyak signature.
     *
     * @param {string} id
     */
    async findByIdForVerification(id) {
        return this.prisma.signatureGroup.findUnique({
            where: { id },
            select: {
                id: true,
                signedAt: true,
                ipAddress: true,
                accessCode: true,
                retryCount: true,
                lockedUntil: true,
                signer: {
                    select: { id: true, name: true, email: true },
                },
                documentVersion: {
                    select: {
                        id: true,
                        url: true,
                        hash: true,
                        signedFileHash: true,
                        document: {
                            select: {
                                id: true,
                                title: true,
                                createdAt: true,
                                owner: {
                                    select: { id: true, name: true, email: true },
                                },
                            },
                        },
                    },
                },
            },
        });
    }

    /**
     * [READ] Find Specific User's Signature in a Version
     */
    async findBySignerAndVersion(userId, documentVersionId) {
        return this.prisma.signatureGroup.findFirst({
            where: { signerId: userId, documentVersionId: documentVersionId },
        });
    }

    /**
     * [READ] Get All Signatures for a Version
     * [GP-5] Safety net: take 100 max untuk mencegah payload explosion.
     */
    async findAllByVersionId(documentVersionId) {
        return this.prisma.signatureGroup.findMany({
            where: { documentVersionId: documentVersionId },
            orderBy: { signedAt: "asc" },
            take: 100,
            include: {
                signer: {
                    select: { id: true, name: true, email: true }
                }
            },
        });
    }

    /**
     * [NETWORK-IDEMPOTENCY] Ambil access code final untuk dokumen group yang
     * sudah completed. Setelah finalisasi, Document.currentVersionId menunjuk
     * ke PDF final baru, sedangkan SignatureGroup tetap terhubung ke version
     * sebelum burn PDF melalui GroupDocumentSigner.signatureGroupId.
     */
    async findFinalAccessCodeByDocumentId(documentId) {
        const signature = await this.prisma.signatureGroup.findFirst({
            where: {
                status: "SIGNED",
                accessCode: { not: null },
                requestData: {
                    is: { documentId },
                },
            },
            select: { accessCode: true },
            orderBy: { signedAt: "asc" },
        });

        return signature?.accessCode || null;
    }

    /**
     * [UPDATE]
     * [FIX #15] Logika `signedAt` dibuat eksplisit:
     *   - Jika caller memberikan `signedAt`, pakai itu.
     *   - Jika status diset ke 'SIGNED' / 'final' dan caller tidak memberikan `signedAt`, set ke `new Date()`.
     *   - Selain itu, biarkan undefined (tidak menggeser nilai existing).
     */
    async update(id, data) {
        try {
            let statusValue;
            if (data.status !== undefined) {
                statusValue = normalizeSignatureStatus(data.status);
            }

            let signedAtValue;
            if (data.signedAt !== undefined) {
                signedAtValue = data.signedAt;
            } else if (statusValue === "SIGNED" || data.status === "final") {
                signedAtValue = new Date();
            } else {
                signedAtValue = undefined;
            }

            // Validasi method
            let method = data.method;
            if (method === 'signature') method = 'canvas';
            const VALID_METHODS = ['canvas', 'typed', 'upload', 'qrcode', 'initial', 'stamp', 'text', 'date'];
            if (method && !VALID_METHODS.includes(method)) method = 'canvas';

            return await this.prisma.signatureGroup.update({
                where: { id },
                data: {
                    positionX: data.positionX !== undefined ? parseFloat(data.positionX) : undefined,
                    positionY: data.positionY !== undefined ? parseFloat(data.positionY) : undefined,
                    width: data.width !== undefined ? parseFloat(data.width) : undefined,
                    height: data.height !== undefined ? parseFloat(data.height) : undefined,
                    pageNumber: data.pageNumber,
                    signatureImageUrl: data.signatureImageUrl,
                    storageKey: data.storageKey,
                    consentText: data.consentText,
                    consentTimestamp: data.consentTimestamp !== undefined ? (data.consentTimestamp ? new Date(data.consentTimestamp) : null) : undefined,
                    signerPublicKey: data.signerPublicKey,
                    method,
                    status: statusValue,
                    ipAddress: data.ipAddress,
                    userAgent: data.userAgent,
                    accessCode: data.accessCode,
                    retryCount: data.retryCount,
                    lockedUntil: data.lockedUntil,
                    signedAt: signedAtValue,
                },
                include: {
                    signer: { select: { id: true, name: true, email: true } },
                },
            });
        } catch (error) {
            if (error.code === "P2025") return null;
            throw error;
        }
    }

    /**
     * [DELETE] Single by PK.
     * [FIX #18] Memakai `delete` (bukan `deleteMany`) karena `id` adalah PK unik.
     * Mengembalikan `{ count: 1 }` saat sukses, `{ count: 0 }` saat record tidak ditemukan,
     * agar kompatibel dengan caller existing yang membaca `result.count`.
     */
    async delete(id) {
        try {
            await this.prisma.signatureGroup.delete({ where: { id } });
            return { count: 1 };
        } catch (err) {
            if (err.code === "P2025") return { count: 0 };
            throw err;
        }
    }

    /**
     * [DELETE] Many Drafts (Cleanup)
     */
    async deleteDrafts(documentId, userId) {
        return this.prisma.signatureGroup.deleteMany({
            where: {
                signerId: userId,
                status: "DRAFT",
                documentVersion: {
                    documentId: documentId,
                },
            },
        });
    }

    /**
     * [BARU - REQUIRED FOR ROLLBACK]
     */
    async deleteBySignerAndVersion(userId, documentVersionId) {
        const whereCondition = {
            documentVersionId: documentVersionId,
        };

        if (userId) {
            whereCondition.signerId = userId;
        }

        return this.prisma.signatureGroup.deleteMany({
            where: whereCondition,
        });
    }

    /**
     * [H-1, H-2] Atomic transaction untuk flow signing group:
     *   1. SELECT FOR UPDATE pada Document row → serialize concurrent signers
     *      pada dokumen yang sama (mencegah race count pending → notif ganda).
     *   2. Create/update signature row (SIGNED).
     *   3. Update GroupDocumentSigner status PENDING → SIGNED.
     *   4. Count pending signers → decide isReadyToFinalize.
     *
     * Bila salah satu step gagal, semua di-rollback (atomic).
     *
     * @param {object} params
     * @param {string} params.documentId
     * @param {string} params.userId
     * @param {string|null} params.existingSignatureId - bila ada draft, update; selain itu create.
     * @param {object} params.payload - data signature (sudah divalidasi caller).
     * @returns {Promise<{finalSignature: object, pendingCount: number}>}
     */
    async signWithTransaction({ documentId, userId, existingSignatureId, payload }) {
        return await this.prisma.$transaction(async (tx) => {
            // Step 1: SELECT FOR UPDATE pada Document — serialization point.
            // Postgres akan blocking tx lain yang juga lock row Document yang sama.
            await tx.$executeRaw`
                SELECT "id" FROM "public"."documents"
                WHERE "id" = ${documentId}::uuid
                FOR UPDATE
            `;

            // Step 2: Create atau Update signature row.
            const VALID_METHODS = ['canvas', 'typed', 'upload', 'qrcode', 'initial', 'stamp', 'text', 'date'];
            let method = payload.method || "canvas";
            if (method === 'signature') method = 'canvas';
            if (!VALID_METHODS.includes(method)) method = 'canvas';

            const status = "SIGNED";
            const signedAt = payload.signedAt ? new Date(payload.signedAt) : new Date();

            let finalSignature;
            if (existingSignatureId) {
                finalSignature = await tx.signatureGroup.update({
                    where: { id: existingSignatureId },
                    data: {
                        positionX: parseFloat(payload.positionX),
                        positionY: parseFloat(payload.positionY),
                        width: parseFloat(payload.width || 0),
                        height: parseFloat(payload.height || 0),
                        pageNumber: payload.pageNumber,
                        signatureImageUrl: payload.signatureImageUrl,
                        storageKey: payload.storageKey || null,
                        consentText: payload.consentText || null,
                        consentTimestamp: payload.consentTimestamp ? new Date(payload.consentTimestamp) : null,
                        signerPublicKey: payload.signerPublicKey || null,
                        method,
                        status,
                        ipAddress: payload.ipAddress || null,
                        userAgent: payload.userAgent || null,
                        accessCode: payload.accessCode ?? null,
                        signedAt,
                    },
                    include: {
                        signer: { select: { id: true, name: true, email: true } },
                    },
                });
            } else {
                finalSignature = await tx.signatureGroup.create({
                    data: {
                        documentVersion: { connect: { id: payload.documentVersionId } },
                        signer: { connect: { id: userId } },
                        pageNumber: payload.pageNumber,
                        positionX: parseFloat(payload.positionX),
                        positionY: parseFloat(payload.positionY),
                        width: parseFloat(payload.width || 0),
                        height: parseFloat(payload.height || 0),
                        signatureImageUrl: payload.signatureImageUrl || "",
                        storageKey: payload.storageKey || null,
                        consentText: payload.consentText || null,
                        consentTimestamp: payload.consentTimestamp ? new Date(payload.consentTimestamp) : null,
                        signerPublicKey: payload.signerPublicKey || null,
                        method,
                        category: payload.category || "signing",
                        metadata: payload.metadata || undefined,
                        status,
                        ipAddress: payload.ipAddress || null,
                        userAgent: payload.userAgent || null,
                        accessCode: payload.accessCode ?? null,
                        signedAt,
                    },
                    include: {
                        signer: { select: { id: true, name: true, email: true } },
                    },
                });
            }

            // Step 3: Update GroupDocumentSigner status PENDING → SIGNED.
            const updateResult = await tx.groupDocumentSigner.updateMany({
                where: {
                    documentId,
                    userId,
                    status: "PENDING",
                },
                data: {
                    status: "SIGNED",
                    signatureGroupId: finalSignature.id,
                },
            });

            if (updateResult.count === 0) {
                // User sudah SIGNED atau di-remove dari signer list dalam window ini.
                throw CommonError.BadRequest("Anda sudah menandatangani atau bukan signer aktif untuk dokumen ini.");
            }

            // Step 4: Count pending signers (dalam tx yang sama, akurat).
            const pendingCount = await tx.groupDocumentSigner.count({
                where: {
                    documentId,
                    status: "PENDING",
                },
            });

            return { finalSignature, pendingCount };
        });
    }
}

export default PrismaGroupSignatureRepository;
