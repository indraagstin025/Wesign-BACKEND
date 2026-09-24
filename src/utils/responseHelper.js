/**
 * @file responseHelper.js
 * @description Helper untuk mengirim response JSON yang konsisten ke Client.
 */

/**
 * Mengirim response sukses ke client.
 * 
 * @param {import('express').Response} res - Objek response Express.
 * @param {string} message - Pesan sukses.
 * @param {any} data - Data yang akan dikirim (optional).
 * @param {number} statusCode - HTTP Status Code (default 200).
 * @param {any} meta - Metadata tambahan (pagination) (optional).
 * @param {string|null} statusOverride - Override field "status" (misal: "partial_success" untuk 207).
 * @returns {import('express').Response}
 */
export const sendSuccess = (res, message, data = null, statusCode = 200, meta = null, statusOverride = null) => {
  return res.status(statusCode).json({
    success: statusCode < 300,
    status: statusOverride || "success",
    message,
    ...(data && { data }),
    ...(meta && { meta })
  });
};

/**
 * Mengirim response error ke client (jika tidak menggunakan middleware error yang terpusat).
 * Tapi di proyek ini, kita biasanya menggunakan central error handler.
 */
export const sendError = (res, message, statusCode = 400, data = null) => {
  return res.status(statusCode).json({
    success: false,
    message,
    ...(data && { data })
  });
};
