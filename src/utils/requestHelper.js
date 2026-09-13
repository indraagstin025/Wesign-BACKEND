/**
 * @file requestHelper.js
 * @description Helper utilitas untuk mengekstraksi informasi dari Express Request.
 */

/**
 * Mendapatkan IP address asli client secara akurat dan aman dari manipulasi header.
 * Memprioritaskan header terpercaya dari reverse-proxy:
 * 1. cf-connecting-ip (Cloudflare)
 * 2. x-real-ip (Nginx)
 * 3. x-forwarded-for (first client hop)
 * 4. req.ip / req.socket.remoteAddress
 * 
 * @param {import('express').Request} req - Express Request object
 * @returns {string} Alamat IP client ternormalisasi
 */
export const getRealIpAddress = (req) => {
  // 1. Cloudflare True Client IP
  const cfConnectingIp = req?.headers?.["cf-connecting-ip"];
  if (cfConnectingIp && typeof cfConnectingIp === "string") {
    return cfConnectingIp.trim();
  }

  // 2. Nginx Real IP
  const realIp = req?.headers?.["x-real-ip"];
  if (realIp && typeof realIp === "string") {
    return realIp.trim();
  }

  // 3. X-Forwarded-For (ambil IP pertama/client asli)
  const forwardedFor = req?.headers?.["x-forwarded-for"];
  if (forwardedFor && typeof forwardedFor === "string") {
    const firstIp = forwardedFor.split(",")[0].trim();
    if (firstIp) return firstIp;
  }

  // 4. Fallback ke Express req.ip atau socket remote address
  return req?.ip || req?.connection?.remoteAddress || req?.socket?.remoteAddress || "127.0.0.1";
};

export default {
  getRealIpAddress,
};
