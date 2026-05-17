import CommonError from "../../errors/CommonError.js";

export class PrismaGroupSignatureRepository {
    constructor(prisma) {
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
                method,
                category: rest.category || "signing",
                metadata: rest.metadata || undefined,
                status: rest.status || "draft",

                // [FIX] Data Audit & Security (PENTING)
                ipAddress: rest.ipAddress || null,
                userAgent: rest.userAgent || null,
                accessCode: rest.accessCode || null,

                // ✅ Use signedAt from payload if provided, otherwise use current time
                signedAt: rest.signedAt || new Date(),
            },
            include: {
                signer: { select: { id: true, name: true, email: true } },
            },
        });
    }

    /**
     * [READ] Find One by ID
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
     * [UPDATE]
     * [FIX #15] Logika `signedAt` dibuat eksplisit:
     *   - Jika caller memberikan `signedAt`, pakai itu.
     *   - Jika status diset ke 'final' dan caller tidak memberikan `signedAt`, set ke `new Date()`.
     *   - Selain itu, biarkan undefined (tidak menggeser nilai existing).
     * Tidak lagi men-trigger update `signedAt` hanya berdasarkan kehadiran `ipAddress`.
     */
    async update(id, data) {
        try {
            let signedAtValue;
            if (data.signedAt !== undefined) {
                signedAtValue = data.signedAt;
            } else if (data.status === "final") {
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
                    method,
                    status: data.status,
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
                status: "draft",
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
}