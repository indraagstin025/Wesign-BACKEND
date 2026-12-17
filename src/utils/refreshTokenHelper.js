import crypto from "node:crypto";

const MAX_USER_AGENT_LENGTH = 512;

/**
 * Hash deterministik untuk refresh token. Nilai mentah tidak pernah disimpan
 * di database atau Redis; hash dipakai sebagai lookup key.
 *
 * @param {string} token - Refresh JWT mentah
 * @returns {string} HMAC-SHA256 hex
 */
export const hashRefreshToken = (token) => {
  if (!token) {
    throw new Error("Refresh token wajib diisi untuk di-hash.");
  }
  const secret = process.env.REFRESH_TOKEN_SECRET;
  if (!secret) {
    throw new Error("REFRESH_TOKEN_SECRET harus didefinisikan untuk hashing refresh token.");
  }
  return crypto.createHmac("sha256", secret).update(token).digest("hex");
};

export const normalizeUserAgent = (userAgent) =>
  String(userAgent || "").trim().toLowerCase().slice(0, MAX_USER_AGENT_LENGTH);

/**
 * User-Agent dipakai sebagai binding perangkat. IP tidak dijadikan syarat
 * karena koneksi seluler dan NAT sering berganti alamat dalam satu sesi.
 *
 * @param {string|null} storedUserAgent
 * @param {string|null} currentUserAgent
 * @returns {boolean}
 */
export const isUserAgentMismatch = (storedUserAgent, currentUserAgent) => {
  const stored = normalizeUserAgent(storedUserAgent);
  const current = normalizeUserAgent(currentUserAgent);
  return Boolean(stored && current && stored !== current);
};
