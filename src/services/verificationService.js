import crypto from "crypto";
import CommonError from "../errors/CommonError.js";
import { get, set } from "../lib/cache.js";

/**
 * [BE-3] Verification discovery cache.
 *
 * Endpoint publik `/api/signatures/verify/:id` tidak tahu tipe signature.
 * Discovery mode looping `[PERSONAL, PACKAGE, GROUP]` × 3 round-trip DB
 * worst case (kalau type ada di belakang). Setiap repo punya `include` heavy.
 *
 * Cache simple `signatureId -> type` (string) untuk skip 2/3 query saat
 * repeat verification. TTL 1 jam — signature type immutable, jadi cache
 * relatif lama OK.
 *
 * Key pattern: `sig:type:{signatureId}` → "PERSONAL" | "PACKAGE" | "GROUP"
 * TTL: 3600 detik (1 jam)
 */
const SIG_TYPE_CACHE_TTL_SECONDS = 60 * 60;
const sigTypeCacheKey = (signatureId) => `sig:type:${signatureId}`;

/**
 * @file verificationService.js
 * @description Layanan terpusat untuk verifikasi QR Code, PIN Lock, dan File Hashing.
 * Menghilangkan duplikasi logika di SignatureService, GroupSignatureService, dan PackageService.
 *
 * ## Discovery Mode (M-4)
 *
 * Endpoint publik verifikasi (`/api/signatures/verify/:id`) tidak tahu apakah ID
 * yang dikirim merupakan PERSONAL, GROUP, atau PACKAGE signature. Untuk handle
 * ini ada "Discovery Mode" — `searchVerificationDetails` / `searchUnlock` /
 * `searchVerifyFile` looping `[PERSONAL, PACKAGE, GROUP]` dan return match pertama.
 *
 * **Trade-off & batasan:**
 * - **UUID v4 collision risk: nyaris nol** (~1 in 2^122). Aman untuk asumsi
 *   ID unique cross-type.
 * - **Urutan iterasi penting**: PERSONAL dulu, lalu PACKAGE, lalu GROUP.
 *   Dipilih karena PERSONAL paling banyak volume; GROUP terakhir karena ada
 *   logic khusus error handling (bila dokumen group belum finalized,
 *   `verifyUploadedFile` re-throw error langsung di `searchVerifyFile`).
 * - **Fail-fast**: pada `searchUnlock`, error 400 (PIN salah) atau 403 (terkunci)
 *   akan langsung di-throw — tidak coba tipe berikutnya. Hindari brute-force
 *   PIN lintas tipe.
 * - **Performance**: worst case = 3 query DB sebelum return null. Untuk
 *   trafik produksi tinggi, frontend bisa inject `type` hint di header
 *   untuk skip discovery (TODO future improvement).
 *
 * ## Repository Map
 *
 * Constructor menerima `repositories: { PERSONAL, GROUP, PACKAGE }`. Semua repo
 * harus implement variant light untuk verifikasi:
 * - PERSONAL & GROUP: `findByIdForVerification(id)` — light select.
 * - PACKAGE: `findPackageSignatureById(id)` (nama berbeda untuk konsistensi
 *   API legacy).
 */
export class VerificationService {
    /**
     * @param {Object} repositories - Map berisi repository untuk tiap tipe signature.
     * { PERSONAL: signatureRepository, GROUP: groupSignatureRepository, PACKAGE: packageRepository }
     */
    constructor(repositories) {
        if (!repositories || !repositories.PERSONAL || !repositories.GROUP || !repositories.PACKAGE) {
            throw CommonError.InternalServerError("VerificationService: Repositories wajib lengkap (PERSONAL, GROUP, PACKAGE).");
        }
        this.repositories = repositories;
    }

    /**
     * Internal helper untuk mendapatkan repo berdasarkan tipe.
     * @private
     */
    _getRepository(type) {
        const repo = this.repositories[type];
        if (!repo) throw CommonError.BadRequest(`Tipe verifikasi '${type}' tidak dikenal.`);
        return repo;
    }

    /**
     * Helper internal — fetch signature lengkap dengan relasi untuk verifikasi.
     *
     * [M-9] Sebelumnya inline pattern `(repo.findByIdForVerification || repo.findById).call(repo, ...)`
     *   yang fallback ke method heavy-include bila variant light belum ada.
     *   Sekarang semua repo (PERSONAL, GROUP, PACKAGE) sudah punya variant
     *   verification-specific, jadi tidak perlu fallback. Centralize di helper.
     * @private
     */
    async _findSignatureForVerification(type, signatureId) {
        const repo = this._getRepository(type);
        if (type === 'PACKAGE') {
            return await repo.findPackageSignatureById(signatureId);
        }
        // PERSONAL & GROUP — pakai variant light yang sudah ada di kedua repo.
        return await repo.findByIdForVerification(signatureId);
    }

    /**
     * Mendapatkan detail verifikasi untuk tampilan QR Gatekeeper.
     * Mendukung pencarian otomatis jika tipe tidak diketahui (Discovery Mode).
     */
    async getVerificationDetails(signatureId, type = null) {
        if (!type) return await this.searchVerificationDetails(signatureId);

        const sig = await this._findSignatureForVerification(type, signatureId);

        if (!sig) return null;

        // 1. Cek Proteksi PIN (Gatekeeper)
        if (sig.accessCode) {
            const isTimeLocked = sig.lockedUntil && new Date() < new Date(sig.lockedUntil);
            
            return {
                isLocked: true,
                signatureId: sig.id,
                documentTitle: this._extractDocumentTitle(sig, type) || "Dokumen Terkunci",
                type: type,
                message: isTimeLocked 
                    ? "Akses dibekukan sementara karena terlalu banyak percobaan gagal." 
                    : "Dokumen dilindungi kode akses (PIN). Silakan masukkan PIN yang tertera di dokumen.",
                lockedUntil: sig.lockedUntil
            };
        }

        // 2. Jika tidak terkunci PIN, kembalikan metadata lengkap
        return this._formatVerificationMetadata(sig, type);
    }

    /**
     * Membuka kunci verifikasi dengan PIN dan menangani Rate Limiting.
     */
    async unlockVerification(signatureId, type, inputCode) {
        const repo = this._getRepository(type);
        const sig = await this._findSignatureForVerification(type, signatureId);

        if (!sig) return null;

        // Cek apakah masih dalam masa hukuman (Time Lock)
        if (sig.lockedUntil && new Date() < new Date(sig.lockedUntil)) {
            const waitTime = Math.ceil((new Date(sig.lockedUntil) - new Date()) / 60000);
            throw CommonError.Forbidden(`Dokumen terkunci sementara. Coba lagi dalam ${waitTime} menit.`);
        }

        // Validasi PIN
        if (!sig.accessCode || sig.accessCode !== inputCode) {
            const newRetryCount = (sig.retryCount || 0) + 1;
            const MAX_ATTEMPTS = 3;

            if (newRetryCount >= MAX_ATTEMPTS) {
                const lockTime = new Date(Date.now() + 30 * 60 * 1000); // 30 Menit
                await this._updateSignature(repo, type, sig.id, { retryCount: newRetryCount, lockedUntil: lockTime });
                throw CommonError.Forbidden("Terlalu banyak percobaan salah. Dokumen dikunci selama 30 menit.");
            } else {
                await this._updateSignature(repo, type, sig.id, { retryCount: newRetryCount });
                const sisa = MAX_ATTEMPTS - newRetryCount;
                throw CommonError.BadRequest(`PIN Salah. Sisa percobaan: ${sisa} kali.`);
            }
        }

        // Jika berhasil, reset retry count
        if (sig.retryCount > 0 || sig.lockedUntil) {
            await this._updateSignature(repo, type, sig.id, { retryCount: 0, lockedUntil: null });
        }

        return {
            ...this._formatVerificationMetadata(sig, type, true), // true means masking mode
            isLocked: false,
            requireUpload: true
        };
    }

    /**
     * Verifikasi integritas file yang diunggah dengan membandingkan hash.
     */
    async verifyUploadedFile(signatureId, type, uploadedFileBuffer, inputAccessCode = null) {
        const sig = await this._findSignatureForVerification(type, signatureId);

        if (!sig) return null;

        // Double check PIN jika ada
        if (sig.accessCode && (!inputAccessCode || sig.accessCode !== inputAccessCode)) {
            return { isLocked: true, signatureId: sig.id, type: type, message: "PIN diperlukan." };
        }

        const storedHash = this._extractStoredHash(sig, type);
        if (!storedHash) throw CommonError.InternalServerError("Data hash asli tidak ditemukan.");

        const recalculateHash = crypto.createHash("sha256").update(uploadedFileBuffer).digest("hex");
        const isHashMatch = recalculateHash === storedHash;

        const metadata = this._formatVerificationMetadata(sig, type);
        
        return {
            ...metadata,
            recalculatedFileHash: recalculateHash,
            verificationStatus: isHashMatch ? "VALID" : "INVALID",
            isHashMatch: isHashMatch,
            isLocked: false
        };
    }

    /**
     * Public Search: Mencari signature di semua repository (Discovery).
     *
     * [BE-3] Bila signatureId pernah di-discover sebelumnya, cache kembalikan
     *   tipenya — skip looping 3× DB query. Cache miss → discovery normal,
     *   lalu cache hasilnya untuk request berikutnya.
     */
    async searchVerificationDetails(signatureId) {
        const cachedType = await get(sigTypeCacheKey(signatureId));
        if (cachedType) {
            const details = await this.getVerificationDetails(signatureId, cachedType);
            if (details) return details;
            // Cache stale (signature deleted) — fall through ke discovery
        }

        for (const type of ['PERSONAL', 'PACKAGE', 'GROUP']) {
            try {
                const details = await this.getVerificationDetails(signatureId, type);
                if (details) {
                    // Cache type mapping untuk speed up repeat verify.
                    // Best-effort — bila Redis down, set() return false (no-op).
                    await set(sigTypeCacheKey(signatureId), type, SIG_TYPE_CACHE_TTL_SECONDS);
                    return details;
                }
            } catch (e) {}
        }
        return null;
    }

    /**
     * Public Unlock: Mencari dan membuka kunci di semua repository.
     *
     * [BE-3] Pakai cached type kalau ada — jangan loop 3× DB untuk PIN attempt.
     */
    async searchUnlock(signatureId, inputCode) {
        const cachedType = await get(sigTypeCacheKey(signatureId));
        if (cachedType) {
            try {
                const result = await this.unlockVerification(signatureId, cachedType, inputCode);
                if (result) return result;
            } catch (e) {
                // FAIL FAST: Jika PIN salah (400) atau Terkunci (403), stop pencarian
                if (e.statusCode === 400 || e.statusCode === 403) throw e;
            }
        }

        for (const type of ['PERSONAL', 'PACKAGE', 'GROUP']) {
            // Skip type yang sudah dicoba via cache
            if (type === cachedType) continue;
            try {
                const result = await this.unlockVerification(signatureId, type, inputCode);
                if (result) {
                    await set(sigTypeCacheKey(signatureId), type, SIG_TYPE_CACHE_TTL_SECONDS);
                    return result;
                }
            } catch (e) {
                // FAIL FAST: Jika PIN salah (400) atau Terkunci (403), stop pencarian
                if (e.statusCode === 400 || e.statusCode === 403) throw e;
            }
        }
        return null;
    }

    /**
     * Public Verify File: Mencari dan memverifikasi file di semua repository.
     *
     * [BE-3] Pakai cached type kalau ada — skip 2/3 round-trip DB pada repeat verify.
     */
    async searchVerifyFile(signatureId, fileBuffer, accessCode = null) {
        const cachedType = await get(sigTypeCacheKey(signatureId));
        if (cachedType) {
            try {
                const result = await this.verifyUploadedFile(signatureId, cachedType, fileBuffer, accessCode);
                if (result) return result;
            } catch (e) {
                // Khusus Group: Handle error khusus jika belum finalized
                if (cachedType === 'GROUP' && e.message && e.message.includes("belum difinalisasi")) {
                    throw e;
                }
            }
        }

        for (const type of ['PERSONAL', 'PACKAGE', 'GROUP']) {
            if (type === cachedType) continue;
            try {
                const result = await this.verifyUploadedFile(signatureId, type, fileBuffer, accessCode);
                if (result) {
                    await set(sigTypeCacheKey(signatureId), type, SIG_TYPE_CACHE_TTL_SECONDS);
                    return result;
                }
            } catch (e) {
                // Khusus Group: Handle error khusus jika belum finalized
                if (type === 'GROUP' && e.message && e.message.includes("belum difinalisasi")) {
                   throw e;
                }
            }
        }
        return null;
    }

    /**
     * Helper internal untuk memformat metadata berdasarkan tipe dokumen.
     * @private
     */
    _formatVerificationMetadata(sig, type, isMasked = false) {
        const docVersion = type === 'PACKAGE' ? sig.packageDocument?.docVersion : (type === 'GROUP' ? sig.documentVersion : sig.documentVersion);
        const signer = sig.signer;
        const storedHash = this._extractStoredHash(sig, type);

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

        // Logic khusus untuk Group (menampilkan daftar penanda tangan)
        let groupSigners = null;
        if (type === 'GROUP' && sig._allSigners) {
             groupSigners = sig._allSigners.map(s => ({
                name: s.signer.name,
                email: s.signer.email,
                signedAt: s.signedAt || s.createdAt,
                ipAddress: s.ipAddress || "-"
             }));
        }

        // Main Signer Info (Owner for Group, Signer for Personal/Package)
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

    /**
     * Helper untuk mengekstrak hash tersimpan dari model yang berbeda strukturnya.
     * @private
     */
    _extractStoredHash(sig, type) {
        const docVersion = type === 'PACKAGE' ? sig.packageDocument?.docVersion : (type === 'GROUP' ? sig.documentVersion : sig.documentVersion);
        return docVersion?.signedFileHash || docVersion?.hash;
    }

    /**
     * Helper untuk mengekstrak judul dokumen.
     * @private
     */
    _extractDocumentTitle(sig, type) {
        const docVersion = type === 'PACKAGE' ? sig.packageDocument?.docVersion : sig.documentVersion;
        return docVersion?.document?.title;
    }

    /**
     * Helper untuk update signature metadata (PIN attempts).
     * @private
     */
    async _updateSignature(repo, type, id, data) {
        if (type === 'PACKAGE') {
            return await repo.updateSignature(id, data);
        }
        return await repo.update(id, data);
    }
}
