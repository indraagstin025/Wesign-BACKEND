import GroupSignatureRepository from "../interface/GroupSignatureRepository.js";
import CommonError from "../../errors/CommonError.js";
import { normalizeSignatureStatus } from "../../config/constants.js";
import {
    SignatureStatus,
    SignerStatus,
    SignatureValidMethods,
    SIGNATURE_VALID_METHODS_LIST,
    SignatureCategory,
} from "../../config/documentConstants.js";
import { assertUuid } from "../../utils/validationUtils.js";

/**
 * Apply `transform` hanya jika `value !== undefined`.
 * Return `undefined` bila input undefined.
 *
 * Menggantikan pola `value !== undefined ? transform(value) : undefined` yang
 * memicu Sonar S7735 (negated condition di ternary).
 */
const transformIfDefined = (value, transform) => {
    if (value === undefined) return undefined;
    return transform(value);
};

/**
 * Normalisasi method signature — handle alias "signature" dan whitelist.
 */
const normalizeSignatureMethod = (rawMethod) => {
    let method = rawMethod || SignatureValidMethods.CANVAS;
    if (method === "signature") method = SignatureValidMethods.CANVAS;
    if (!SIGNATURE_VALID_METHODS_LIST.includes(method)) {
        method = SignatureValidMethods.CANVAS;
    }
    return method;
};

/**
 * Parse float, tapi kembalikan `undefined` bila input `undefined`.
 * Menghindari ternary `x !== undefined ? Number.parseFloat(x) : undefined`.
 */
const parseFloatOrUndefined = (value) => {
    if (value === undefined) return undefined;
    return Number.parseFloat(value);
};

/**
 * Resolve `consentTimestamp` untuk flow update:
 * - `undefined` → field tidak diubah
 * - falsy (null/""/0) → set null
 * - valid → Date
 */
const resolveConsentTimestamp = (value) => {
    if (value === undefined) return undefined;
    if (!value) return null;
    return new Date(value);
};

/**
 * Resolve status saat `create` — explicit > derived from signedAt.
 */
const resolveCreateStatus = (explicitStatus, signedAtValue) => {
    if (explicitStatus) return normalizeSignatureStatus(explicitStatus);
    if (signedAtValue) return SignatureStatus.SIGNED;
    return SignatureStatus.DRAFT;
};

/**
 * Resolve `signedAt` saat `create`.
 */
const resolveCreateSignedAt = (explicitSignedAt, status) => {
    if (explicitSignedAt === undefined) {
        return status === SignatureStatus.SIGNED ? new Date() : null;
    }
    return explicitSignedAt;
};

/**
 * Resolve `signedAt` saat `update`.
 */
const resolveUpdateSignedAt = (explicitSignedAt, statusValue, rawStatus) => {
    if (explicitSignedAt === undefined) {
        if (statusValue === SignatureStatus.SIGNED) return new Date();
        if (rawStatus === SignatureStatus.FINAL) return new Date();
        return undefined;
    }
    return explicitSignedAt;
};

export class PrismaGroupSignatureRepository extends GroupSignatureRepository {
    constructor(prisma) {
        super();
        if (!prisma) {
            throw CommonError.InternalServerError("Prisma client tidak ditemukan.");
        }
        this.prisma = prisma;
    }

    /**
     * [CREATE] Group Signature
     * Menyimpan data visual, audit, dan security (ipAddress, userAgent, accessCode).
     */
    async create(data) {
        const { id, documentVersionId, userId, ...rest } = data;

        const method = normalizeSignatureMethod(rest.method);
        const status = resolveCreateStatus(rest.status, rest.signedAt);
        const signedAt = resolveCreateSignedAt(rest.signedAt, status);

        return this.prisma.signatureGroup.create({
            data: {
                id: id,
                documentVersion: { connect: { id: documentVersionId } },
                signer: { connect: { id: userId } },

                // Data Visual
                pageNumber: rest.pageNumber,
                positionX: Number.parseFloat(rest.positionX),
                positionY: Number.parseFloat(rest.positionY),
                width: Number.parseFloat(rest.width || 0),
                height: Number.parseFloat(rest.height || 0),
                signatureImageUrl: rest.signatureImageUrl || "",
                storageKey: rest.storageKey || null,
                consentText: rest.consentText || null,
                consentTimestamp: rest.consentTimestamp ? new Date(rest.consentTimestamp) : null,
                signerPublicKey: rest.signerPublicKey || null,
                method,
                category: rest.category || SignatureCategory.SIGNING,
                metadata: rest.metadata || undefined,
                status,

                // Data Audit & Security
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
                                owner: true,
                            },
                        },
                    },
                },
            },
        });
    }

    /**
     * [BE-17] Light variant — hanya select field yang dibutuhkan untuk
     *   authorization / ownership check.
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
     */
    async updateConditional({ id, signerId, requireStatus, data }) {
        const cleanData = {};
        if (data.positionX !== undefined) cleanData.positionX = data.positionX;
        if (data.positionY !== undefined) cleanData.positionY = data.positionY;
        if (data.width !== undefined) cleanData.width = data.width;
        if (data.height !== undefined) cleanData.height = data.height;
        if (data.pageNumber !== undefined) cleanData.pageNumber = data.pageNumber;

        const normalizedRequireStatus = requireStatus
            ? normalizeSignatureStatus(requireStatus)
            : undefined;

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
     */
    async findByIdForVerification(id) {
        return this.prisma.signatureGroup.findUnique({
            where: { id },
            select: {
                id: true,
                status: true,
                deletedAt: true,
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
                                status: true,
                                deletedAt: true,
                                createdAt: true,
                                currentVersionId: true,
                                currentVersion: {
                                    select: { id: true, url: true, signedFileHash: true },
                                },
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
     * Memindahkan seluruh signature grup berstatus SIGNED dari versi sumber
     * ke versi final bertanda tangan dan menyematkan accessCode (PIN) ke semua
     * signature tersebut secara seragam.
     */
    async rebindVersionSignatures(sourceVersionId, newVersionId, { accessCode = null, transaction = null } = {}) {
        if (!sourceVersionId || !newVersionId) return { count: 0 };
        const client = transaction || this.prisma;
        return client.signatureGroup.updateMany({
            where: {
                documentVersionId: sourceVersionId,
                status: SignatureStatus.SIGNED,
                deletedAt: null,
            },
            data: {
                documentVersionId: newVersionId,
                ...(accessCode ? { accessCode } : {}),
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
     * [GP-5] Safety net: take 100 max.
     */
    async findAllByVersionId(documentVersionId) {
        return this.prisma.signatureGroup.findMany({
            where: { documentVersionId: documentVersionId },
            orderBy: { signedAt: "asc" },
            take: 100,
            include: {
                signer: {
                    select: { id: true, name: true, email: true },
                },
            },
        });
    }

    /**
     * [NETWORK-IDEMPOTENCY] Ambil access code final untuk dokumen group.
     */
    async findFinalAccessCodeByDocumentId(documentId) {
        const signature = await this.prisma.signatureGroup.findFirst({
            where: {
                status: SignatureStatus.SIGNED,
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
     * [FIX #15] Logika `signedAt` dibuat eksplisit.
     */
    async update(id, data) {
        try {
            let statusValue;
            if (data.status !== undefined) {
                statusValue = normalizeSignatureStatus(data.status);
            }

            const signedAtValue = resolveUpdateSignedAt(data.signedAt, statusValue, data.status);

            const method = transformIfDefined(data.method, normalizeSignatureMethod);

            return await this.prisma.signatureGroup.update({
                where: { id },
                data: {
                    positionX: parseFloatOrUndefined(data.positionX),
                    positionY: parseFloatOrUndefined(data.positionY),
                    width: parseFloatOrUndefined(data.width),
                    height: parseFloatOrUndefined(data.height),
                    pageNumber: data.pageNumber,
                    signatureImageUrl: data.signatureImageUrl,
                    storageKey: data.storageKey,
                    consentText: data.consentText,
                    consentTimestamp: resolveConsentTimestamp(data.consentTimestamp),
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
                status: SignatureStatus.DRAFT,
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
     * [H-1, H-2] Atomic transaction untuk flow signing group.
     * N-12: validasi UUID sebelum cast `::uuid`.
     */
    async signWithTransaction({ documentId, userId, existingSignatureId, payload }) {
        // N-12: validasi UUID lebih awal agar error jelas & tidak sampai ke Postgres
        assertUuid(documentId, "documentId");

        return await this.prisma.$transaction(async (tx) => {
            // Step 1: SELECT FOR UPDATE pada Document — serialization point.
            await tx.$executeRaw`
        SELECT "id" FROM "public"."documents"
        WHERE "id" = ${documentId}::uuid
        FOR UPDATE
      `;

            // Step 2: Create atau Update signature row.
            const method = normalizeSignatureMethod(payload.method);
            const status = SignatureStatus.SIGNED;
            const signedAt = payload.signedAt ? new Date(payload.signedAt) : new Date();

            let finalSignature;
            if (existingSignatureId) {
                finalSignature = await tx.signatureGroup.update({
                    where: { id: existingSignatureId },
                    data: {
                        positionX: Number.parseFloat(payload.positionX),
                        positionY: Number.parseFloat(payload.positionY),
                        width: Number.parseFloat(payload.width || 0),
                        height: Number.parseFloat(payload.height || 0),
                        pageNumber: payload.pageNumber,
                        signatureImageUrl: payload.signatureImageUrl,
                        storageKey: payload.storageKey || null,
                        consentText: payload.consentText || null,
                        consentTimestamp: payload.consentTimestamp
                            ? new Date(payload.consentTimestamp)
                            : null,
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
                        positionX: Number.parseFloat(payload.positionX),
                        positionY: Number.parseFloat(payload.positionY),
                        width: Number.parseFloat(payload.width || 0),
                        height: Number.parseFloat(payload.height || 0),
                        signatureImageUrl: payload.signatureImageUrl || "",
                        storageKey: payload.storageKey || null,
                        consentText: payload.consentText || null,
                        consentTimestamp: payload.consentTimestamp
                            ? new Date(payload.consentTimestamp)
                            : null,
                        signerPublicKey: payload.signerPublicKey || null,
                        method,
                        category: payload.category || SignatureCategory.SIGNING,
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
                    status: SignerStatus.PENDING,
                },
                data: {
                    status: SignerStatus.SIGNED,
                    signatureGroupId: finalSignature.id,
                },
            });

            if (updateResult.count === 0) {
                throw CommonError.BadRequest(
                    "Anda sudah menandatangani atau bukan signer aktif untuk dokumen ini."
                );
            }

            // Step 4: Count pending signers.
            const pendingCount = await tx.groupDocumentSigner.count({
                where: {
                    documentId,
                    status: SignerStatus.PENDING,
                },
            });

            return { finalSignature, pendingCount };
        });
    }
}

export default PrismaGroupSignatureRepository;