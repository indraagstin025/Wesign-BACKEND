import logger from "../utils/logger.js";

let ioInstance = null;

export const registerSocketServer = (io) => {
  ioInstance = io || null;
};

/**
 * Memutus semua socket milik user. Dipakai saat akun disuspend, dihapus, atau
 * tokennya dicabut karena aktivitas mencurigakan.
 *
 * @param {string} userId
 * @param {{ reason?: string, message?: string }} [options]
 * @returns {Promise<number>} jumlah socket yang diputus
 */
export const disconnectUserSockets = async (userId, options = {}) => {
  if (!ioInstance || !userId) return 0;

  const reason = options.reason || "account-inactive";
  const message =
    options.message || "Sesi Anda berakhir karena status akun berubah. Silakan login kembali.";

  try {
    const sockets = await ioInstance.in(`user:${userId}`).fetchSockets();
    for (const socket of sockets) {
      socket.emit("session_expired", { message, reason });
      socket.disconnect(true);
    }
    return sockets.length;
  } catch (error) {
    logger.warn(`[socket] Gagal memutus socket user ${userId}: ${error.message}`);
    return 0;
  }
};
