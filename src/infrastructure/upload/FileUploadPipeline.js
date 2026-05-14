import CommonError from "../../errors/CommonError.js";
import DocumentError from "../../errors/DocumentError.js";
import { DOCUMENT_LIMITS } from "../../config/constants.js";
import { isPdfEncrypted, isPdfImageOnly } from "../../utils/pdfValidator.js";
import { Hasher } from "../hashing/Hasher.js";

export class FileUploadPipeline {
  constructor({
    fileStorage,
    hasher = new Hasher(),
    maxFileSize = DOCUMENT_LIMITS.MAX_FILE_SIZE,
    pdfValidator = { isPdfEncrypted, isPdfImageOnly },
  }) {
    this.fileStorage = fileStorage;
    this.hasher = hasher;
    this.maxFileSize = maxFileSize;
    this.pdfValidator = pdfValidator;
  }

  async validate(file) {
    if (!file || !file.buffer || file.size === 0) {
      throw CommonError.BadRequest("File dokumen tidak valid atau kosong.");
    }
    if (file.mimetype !== "application/pdf") {
      throw CommonError.BadRequest("Hanya file PDF yang diperbolehkan.");
    }

    try {
      if (await this.pdfValidator.isPdfEncrypted(file.buffer)) {
        throw DocumentError.EncryptedFileNotAllowed("File PDF terproteksi password tidak diperbolehkan.");
      }
      if (await this.pdfValidator.isPdfImageOnly(file.buffer)) {
        throw CommonError.BadRequest("PDF hasil scan (Hanya Gambar) ditolak. Butuh Digital PDF.");
      }
    } catch (error) {
      if (error instanceof DocumentError || error.status) throw error;
      throw CommonError.BadRequest(error.message || "Gagal memvalidasi konten PDF.");
    }
  }

  async upload(userId, file) {
    await this.validate(file);

    if (file.size > this.maxFileSize) {
      const labelMb = Math.round(this.maxFileSize / (1024 * 1024));
      throw CommonError.BadRequest(`Ukuran file melebihi batas (${labelMb} MB).`);
    }

    const hash = this.hasher.sha256Hex(file.buffer);
    const filePath = await this.fileStorage.uploadDocument(file, userId);

    return { hash, filePath };
  }
}
