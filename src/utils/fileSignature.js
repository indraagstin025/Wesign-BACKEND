/**
 * [P1-01][P1-10] Magic bytes validation utility.
 *
 * Multer fileFilter hanya cek mimetype dari Content-Type header yang bisa
 * di-spoof oleh client. Magic bytes check memastikan isi file benar-benar
 * sesuai format yang dideklarasikan.
 *
 * Format signatures:
 *   PDF   : %PDF         → 0x25 0x50 0x44 0x46
 *   DOC   : OLE2         → D0 CF 11 E0 A1 B1 1A E1
 *   DOCX  : ZIP (Office) → 50 4B (PK)
 *   JPEG  :              → FF D8 FF
 *   PNG   :              → 89 50 4E 47
 *   WEBP  : RIFF...WEBP  → 52 49 46 46 .. .. .. .. 57 45 42 50
 */

export const MAGIC_BYTES = {
  "application/pdf": [0x25, 0x50, 0x44, 0x46],
  "application/msword": [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [
    0x50, 0x4b,
  ],
  "image/jpeg": [0xff, 0xd8, 0xff],
  "image/jpg": [0xff, 0xd8, 0xff],
  "image/png": [0x89, 0x50, 0x4e, 0x47],
  "image/webp": [0x52, 0x49, 0x46, 0x46], // bytes 8-11 must be 57 45 42 50
};

/**
 * Cek apakah buffer dimulai dengan magic bytes yang sesuai untuk mimetype.
 * @param {Buffer} buffer
 * @param {string} mimetype
 * @returns {boolean}
 */
export function checkMagicBytes(buffer, mimetype) {
  const expected = MAGIC_BYTES[mimetype];
  if (!expected) return false;
  if (!buffer || buffer.length < expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (buffer[i] !== expected[i]) return false;
  }
  // Special case: WEBP has signature at offset 8
  if (mimetype === "image/webp") {
    if (buffer.length < 12) return false;
    if (
      buffer[8] !== 0x57 ||
      buffer[9] !== 0x45 ||
      buffer[10] !== 0x42 ||
      buffer[11] !== 0x50
    ) {
      return false;
    }
  }
  return true;
}