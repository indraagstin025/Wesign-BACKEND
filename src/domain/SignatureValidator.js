import CommonError from "../errors/CommonError.js";

/**
 * @file SignatureValidator.js
 * @description [L-1] Helper terpusat untuk validasi `signatureImageUrl`.
 *
 * Sebelumnya logic ini diduplikasi di 3 service:
 *   - `signatureService._validateSignatureImageUrl` (allow data URI + https)
 *   - `groupSignatureService._validateSignatureImageUrl` (allow data URI + https)
 *   - `groupDocumentUseCases._validateSignatureImageUrl` (allow data URI ONLY)
 *
 * Centralize di sini dengan flag `allowHttps`. Cocok dengan SSRF guard di
 * `pdfService` (CR-5) — URL https hanya valid bila lolos host allowlist
 * (di-validate kemudian saat pdfService fetch).
 */

const MAX_DATA_URI_BYTES = 700_000; // ~500KB raw image (base64 overhead ~33%)

/**
 * Validasi format `signatureImageUrl`.
 *
 * @param {string|null|undefined} url - URL gambar tanda tangan dari client.
 * @param {{ allowHttps?: boolean }} [options]
 *   - `allowHttps` (default `true`): apakah URL `https://` (mis. signed URL
 *     Backblaze untuk saved assets) diizinkan. Set `false` untuk flow yang
 *     hanya menerima data URI (mis. assign signer di group document).
 * @throws {CommonError.BadRequest} bila format atau ukuran tidak valid.
 */
export const validateSignatureImageUrl = (url, { allowHttps = true } = {}) => {
  if (!url) return;

  const isDataUri = url.startsWith("data:image/");
  const isHttps = url.startsWith("https://");

  if (allowHttps) {
    if (!isDataUri && !isHttps) {
      throw CommonError.BadRequest(
        "Format tanda tangan tidak valid. Hanya data URI gambar atau URL HTTPS yang diperbolehkan."
      );
    }
  } else {
    if (!isDataUri) {
      throw CommonError.BadRequest(
        "Format tanda tangan tidak valid. Hanya data URI gambar yang diperbolehkan."
      );
    }
  }

  // Validasi ukuran hanya untuk data URI (URL remote tidak bisa dicek panjangnya di sini —
  // size cap dilakukan saat fetch di pdfService.safeFetchBuffer).
  if (isDataUri && url.length > MAX_DATA_URI_BYTES) {
    throw CommonError.BadRequest("Ukuran gambar tanda tangan terlalu besar (maks ~500KB).");
  }
};
