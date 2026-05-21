import { sendWhatsappNotification } from "../utils/whatsappSender.js";

/**
 * Service untuk mengelola seluruh notifikasi sistem (WhatsApp, Email, dsb).
 * Digunakan oleh Service lain untuk memberikan update kepada user.
 */
export class NotificationService {
  constructor(userRepository) {
    this.userRepository = userRepository;
  }

  /**
   * Mengirim notifikasi WhatsApp kepada daftar penanda tangan.
   * @param {string[]} userIds - Daftar ID user yang akan diberi tahu.
   * @param {string} docTitle - Judul dokumen terkait.
   * @param {string} groupName - Nama grup (jika ada).
   * @returns {Promise<void>}
   */
  async notifySigners(userIds, docTitle, groupName = "Signify") {
    if (!userIds || userIds.length === 0) return;

    try {
      const users = await this.userRepository.findMany({
        where: { id: { in: userIds } },
        select: {
          id: true,
          name: true,
          phoneNumber: true,
        },
      });

      const appUrl = (process.env.CLIENT_URL || "http://localhost:5173").replace(/\/$/, "");
      const documentLink = `${appUrl}/dashboard/documents`;

      const notificationPromises = users.map(async (user) => {
        if (!user.phoneNumber) return;

        const message = `Halo *${user.name}*! 👋

Anda diminta untuk menandatangani dokumen baru di *${groupName}*.

📄 Judul: *${docTitle}*

Silakan klik link di bawah ini untuk melihat dokumen:
👉 ${documentLink}

Terima kasih.`;

        return sendWhatsappNotification(user.phoneNumber, message);
      });

      await Promise.allSettled(notificationPromises);
    } catch (error) {
      console.error("[NotificationService] Gagal mengirim notifikasi batch:", error.message);
    }
  }

  /**
   * Mengirim notifikasi kepada Admin Grup bahwa dokumen siap difinalisasi (Burn PDF).
   * @param {string} adminUserId - ID Admin Grup.
   * @param {string} docTitle - Judul dokumen terkait.
   * @param {string} groupName - Nama grup.
   */
  async notifyAdminReadyToFinalize(adminUserId, docTitle, groupName = "Signify") {
    if (!adminUserId) return;

    try {
      const admin = await this.userRepository.findById(adminUserId);
      if (!admin || !admin.phoneNumber) return;

      const appUrl = (process.env.CLIENT_URL || "http://localhost:5173").replace(/\/$/, "");
      const documentLink = `${appUrl}/dashboard/groups`;

      const message = `Halo *${admin.name}*! 👋
      
Kabar baik! Seluruh penanda tangan untuk dokumen di grup *${groupName}* telah selesai. 🥳

📄 Judul: *${docTitle}*

Dokumen ini sekarang **SIAP DIFINALISASI** oleh Anda sebagai Admin. Silakan klik link di bawah ini untuk memproses burn PDF:
👉 ${documentLink}

Terima kasih.`;

      await sendWhatsappNotification(admin.phoneNumber, message);
    } catch (error) {
      console.error("[NotificationService] Gagal mengirim notifikasi ke Admin:", error.message);
    }
  }

  /**
   * Mengirim notifikasi kepada Admin Grup bahwa seorang signer menolak dokumen.
   * @param {string} adminUserId - ID Admin Grup.
   * @param {string} docTitle - Judul dokumen terkait.
   * @param {string} groupName - Nama grup.
   * @param {string|null} reason - Alasan penolakan.
   */
  async notifyAdminDocumentRejected(adminUserId, docTitle, groupName = "Signify", reason = null) {
    if (!adminUserId) return;

    try {
      const admin = await this.userRepository.findById(adminUserId);
      if (!admin || !admin.phoneNumber) return;

      const appUrl = (process.env.CLIENT_URL || "http://localhost:5173").replace(/\/$/, "");
      const documentLink = `${appUrl}/dashboard/groups`;

      const reasonText = reason ? `\n📝 Alasan: _${reason}_` : "";

      const message = `Halo *${admin.name}*! ⚠️

Seorang penanda tangan telah **MENOLAK** dokumen di grup *${groupName}*.

📄 Judul: *${docTitle}*${reasonText}

Anda dapat mengganti penanda tangan atau merevisi dokumen melalui:
👉 ${documentLink}

Terima kasih.`;

      await sendWhatsappNotification(admin.phoneNumber, message);
    } catch (error) {
      console.error("[NotificationService] Gagal mengirim notifikasi rejection ke Admin:", error.message);
    }
  }
}
