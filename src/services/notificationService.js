import WhatsAppNotificationService from "../infrastructure/notifications/WhatsAppNotificationService.js";

/**
 * Service untuk mengelola seluruh notifikasi sistem (WhatsApp, Email, dsb).
 * Digunakan oleh Service lain untuk memberikan update kepada user.
 */
export class NotificationService {
  constructor(userRepository) {
    this.whatsAppNotificationService = new WhatsAppNotificationService(userRepository);
  }

  async notifySigners(userIds, docTitle, groupName = "Signify") {
    return this.whatsAppNotificationService.notifySigners(userIds, docTitle, groupName);
  }

  async notifyAdminReadyToFinalize(adminUserId, docTitle, groupName = "Signify") {
    return this.whatsAppNotificationService.notifyAdminReadyToFinalize(adminUserId, docTitle, groupName);
  }

  async notifyAdminDocumentRejected(adminUserId, docTitle, groupName = "Signify", reason = null) {
    return this.whatsAppNotificationService.notifyAdminDocumentRejected(adminUserId, docTitle, groupName, reason);
  }
}
