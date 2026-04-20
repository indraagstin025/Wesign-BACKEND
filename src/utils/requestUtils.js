/**
 * @file requestUtils.js
 * @description Utilitas untuk mempermudah ekstraksi data dari request object.
 */

/**
 * Mengambil fingerprint/identitas perangkat dari request.
 * 
 * @param {import('express').Request} req - Objek request Express.
 * @returns {Object} Fingerprint berisi IP dan User-Agent.
 */
export const getFingerprint = (req) => {
  return {
    ip: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
    userAgent: req.headers['user-agent']
  };
};
