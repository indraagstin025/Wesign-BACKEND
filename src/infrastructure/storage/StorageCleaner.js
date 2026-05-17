export class StorageCleaner {
  constructor({ fileStorage }) {
    this.fileStorage = fileStorage;
  }

  async safeDelete(filePath) {
    if (!filePath) return;
    try {
      await this.fileStorage.deleteFile(filePath);
    } catch (e) {
      console.warn(`[Warning] Gagal cleanup file storage ${filePath}:`, e.message);
    }
  }
}
