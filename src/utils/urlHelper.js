// src/utils/urlHelper.js
import 'dotenv/config';

// Hardcode bucket sesuai FileStorage Anda
const SUPABASE_BUCKET = "avatar";
const SUPABASE_URL = process.env.SUPABASE_URL;

/**
 * [L-3] Builder URL verifikasi tanda tangan.
 *
 * Sebelumnya logic ini diduplikasi di 3 service (signatureService, packageUseCases,
 * groupDocumentUseCases) dengan format: `${BASE.replace(/\/$/, "")}/verify/${id}`.
 * Centralize agar pattern konsisten dan env override (`VERIFICATION_URL`)
 * cuma perlu di-handle di satu tempat.
 *
 * @param {string} signatureId - ID signature yang akan di-verify (PERSONAL/GROUP/PACKAGE).
 * @returns {string} Full URL ke halaman verifikasi (mis. `https://wesign.com/verify/<id>`).
 */
export const buildVerificationUrl = (signatureId) => {
    const base = (process.env.VERIFICATION_URL || "http://localhost:5173").replace(/\/$/, "");
    return `${base}/verify/${signatureId}`;
};

export const formatAvatarUrl = (path) => {
    if (!path) return null;

    // FIX: Deteksi jika URL ganda (Supabase Prefix + Google URL)
    // Contoh: https://xxx.supabase.co/.../avatar/https://lh3.googleusercontent.com/...
    if (path.includes("/storage/v1/object/public/avatar/http")) {
        const parts = path.split("/storage/v1/object/public/avatar/");
        // Ambil bagian terakhir yang merupakan URL asli
        return parts[parts.length - 1];
    }

    // Jika path sudah URL lengkap (misal dari Google), biarkan
    if (path.startsWith("http")) return path;

    // Jika env belum siap, kembalikan path aslinya (fallback)
    if (!SUPABASE_URL) return path;

    // Rakit URL Lengkap
    return `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${path}`;
};