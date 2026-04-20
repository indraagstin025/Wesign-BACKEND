/**
 * @file fileUtils.js
 * @description Utilitas pemrosesan file dan sanitasi data.
 */

/**
 * Membersihkan nama file dari karakter yang tidak aman untuk sistem file atau download.
 * 
 * @param {string} title - Judul dokumen asli.
 * @param {string} extension - Ekstensi file (default: .pdf).
 * @returns {string} Nama file yang sudah disanitasi.
 */
export const sanitizeFilename = (title, extension = ".pdf") => {
  if (!title) return `document_${Date.now()}${extension}`;
  
  const sanitizedTitle = title
    .replace(/\.pdf$/i, "") // Hapus ekstensi jika ada
    .replace(/[\s/\\?%*:|"<>]/g, "_") // Ganti karakter bahaya dengan underscore
    .trim();
    
  return `${sanitizedTitle}${extension}`;
};

/**
 * Helper untuk mendapatkan versi string dari ukuran file (Human Readable).
 * @param {number} bytes 
 */
export const formatBytes = (bytes) => {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
};
