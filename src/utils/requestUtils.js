import { getRealIpAddress } from "./requestHelper.js";

/**
 * Mengambil fingerprint/identitas perangkat dari request.
 *
 * @param {import('express').Request} req - Objek request Express.
 * @returns {Object} Fingerprint berisi IP dan User-Agent.
 */
export const getFingerprint = (req) => {
  return {
    ip: getRealIpAddress(req),
    userAgent: req.headers["user-agent"],
  };
};
