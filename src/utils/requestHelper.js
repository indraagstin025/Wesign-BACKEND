/**
 * @file requestHelper.js
 * @description Helper utilitas untuk mengekstraksi informasi dari Express Request.
 */

/**
 * Mendapatkan IP client dari `req.ip`. Nilai ini hanya mengikuti header
 * proxy (X-Forwarded-For) bila `trust proxy` Express dikonfigurasi dengan
 * jumlah hop yang benar. Header klien tidak dibaca langsung supaya
 * rate-limit dan lockout tidak bisa diakali dengan mengganti header.
 *
 * @param {import('express').Request} req - Express Request object
 * @returns {string} Alamat IP client ternormalisasi
 */
export const getRealIpAddress = (req) =>
  req?.ip || req?.socket?.remoteAddress || req?.connection?.remoteAddress || "127.0.0.1";

export default {
  getRealIpAddress,
};
