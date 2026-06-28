import CommonError from '../../errors/CommonError.js';

export const SIG_TYPE_CACHE_TTL_SECONDS = 60 * 60;
export const VERIFICATION_TYPES = Object.freeze(["PERSONAL", "PACKAGE", "GROUP"]);

export const sigTypeCacheKey = (signatureId) => `sig:type:${signatureId}`;

export function getRepository(repositories, type) {
    const repo = repositories[type];
    if (!repo) throw CommonError.BadRequest(`Tipe verifikasi '${type}' tidak dikenal.`);
    return repo;
}

export async function findSignatureForVerification(repositories, type, signatureId) {
    const repo = getRepository(repositories, type);
    if (type === 'PACKAGE') {
        return await repo.findPackageSignatureById(signatureId);
    }
    return await repo.findByIdForVerification(signatureId);
}

export async function updateSignature(repositories, type, id, data) {
    const repo = getRepository(repositories, type);
    if (type === 'PACKAGE') {
        return await repo.updateSignature(id, data);
    }
    return await repo.update(id, data);
}

export function extractStoredHash(sig, type) {
    const docVersion = type === 'PACKAGE' ? sig.packageDocument?.docVersion : (type === 'GROUP' ? sig.documentVersion : sig.documentVersion);
    return docVersion?.signedFileHash || docVersion?.hash;
}

export function extractDocumentTitle(sig, type) {
    const docVersion = type === 'PACKAGE' ? sig.packageDocument?.docVersion : sig.documentVersion;
    return docVersion?.document?.title;
}

export function formatVerificationMetadata(sig, type, isMasked = false) {
    const docVersion = type === 'PACKAGE' ? sig.packageDocument?.docVersion : (type === 'GROUP' ? sig.documentVersion : sig.documentVersion);
    const signer = sig.signer;
    const storedHash = extractStoredHash(sig, type);

    if (isMasked) {
        return {
            signerName: null,
            signerEmail: null,
            signerIpAddress: null,
            signedAt: null,
            documentTitle: docVersion?.document?.title || "Judul Tersembunyi",
            storedFileHash: storedHash,
            verificationStatus: "REGISTERED",
            type: type
        };
    }

    let groupSigners = null;
    if (type === 'GROUP' && sig._allSigners) {
         groupSigners = sig._allSigners.map(s => ({
            name: s.signer.name,
            email: s.signer.email,
            signedAt: s.signedAt || s.createdAt,
            ipAddress: s.ipAddress || "-"
         }));
    }

    const mainSigner = (type === 'GROUP' && docVersion?.document?.owner) ? docVersion.document.owner : signer;

    return {
        signerName: mainSigner?.name || "Unknown",
        signerEmail: mainSigner?.email || "-",
        signerIpAddress: sig.ipAddress || "-",
        documentTitle: docVersion?.document?.title || "Untitled",
        signedAt: (type === 'GROUP') ? docVersion?.document?.createdAt : (sig.signedAt || sig.createdAt),
        storedFileHash: storedHash,
        verificationStatus: (storedHash) ? "REGISTERED" : "PENDING",
        verificationMessage: (storedHash) ? "Tanda tangan terdaftar dan valid." : "Menunggu proses finalisasi.",
        originalDocumentUrl: docVersion?.url,
        type: type,
        ...(groupSigners && { groupSigners })
    };
}

export function typesExcept(cachedType) {
    return VERIFICATION_TYPES.filter((type) => type !== cachedType);
}

export function isUnlockFailFastError(error) {
    return error.statusCode === 400 || error.statusCode === 403;
}

export function isGroupNotFinalizedError(type, error) {
    return type === "GROUP" && error.message?.includes("belum difinalisasi");
}
