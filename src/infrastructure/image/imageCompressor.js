import sharp from 'sharp';
import logger from '../../utils/logger.js';

/**
 * @file imageCompressor.js
 * @description Kompresi image asset signature/initial/stamp/text/date.
 *
 * Tujuan:
 *   - Reduce size image yang user upload (kadang sampai 1-2 MB) jadi <100KB
 *     supaya browser cepat decode + render saat drag/resize di GroupSigningPage
 *   - Hemat Backblaze storage + bandwidth (download per render asset)
 *   - Speed up audit trail generation (image di-fetch + decode untuk preview)
 *
 * Strategi:
 *   - Trim transparent edges (signature canvas biasanya banyak whitespace
 *     transparan di tepi → bounding box ketat = visual lebih baik + size kecil)
 *   - Resize max 800x400 px (display max signature di PDF page biasa 600x300)
 *   - Re-encode PNG dengan compressionLevel 9 + adaptive filter
 *   - Skip resize kalau already smaller than max
 *   - Best-effort: kalau sharp gagal (mis. SVG / format aneh), return buffer
 *     original supaya upload tetap sukses
 *
 * Trade-off:
 *   - PNG max compression butuh CPU (~50-150ms per image di Railway shared vCPU)
 *   - Acceptable karena upload bukan hot path (user upload sekali, baca berkali)
 */

const MAX_WIDTH = 800;
const MAX_HEIGHT = 400;

/**
 * Compress image buffer.
 *
 * @param {Buffer} buffer - Original image buffer
 * @param {object} [options]
 * @param {boolean} [options.trim=true] - Trim transparent edges
 * @param {number} [options.maxWidth=800]
 * @param {number} [options.maxHeight=400]
 * @returns {Promise<{ buffer: Buffer, mimeType: string, width: number, height: number, originalSize: number, compressedSize: number }>}
 *   Hasil compress + metadata. Kalau compress gagal, return buffer asli dengan
 *   `originalSize === compressedSize` untuk caller bisa skip log "compressed".
 */
export async function compressSignatureAsset(buffer, options = {}) {
  const { trim = true, maxWidth = MAX_WIDTH, maxHeight = MAX_HEIGHT } = options;
  const originalSize = buffer.length;

  try {
    let pipeline = sharp(buffer);
    const metadata = await pipeline.metadata();

    // Skip non-raster (SVG dll) — sharp bisa decode tapi result-nya tidak
    // selalu meaningful untuk signature. Return apa adanya.
    if (!metadata.width || !metadata.height) {
      return {
        buffer,
        mimeType: 'image/png',
        width: 0,
        height: 0,
        originalSize,
        compressedSize: originalSize,
      };
    }

    // Trim transparent edges. Cocok untuk signature canvas yang biasanya
    // ada whitespace transparan di sekitar coretan.
    // Threshold default 10 — toleransi anti-aliasing tipis tetap dipotong.
    if (trim) {
      pipeline = pipeline.trim({ threshold: 10 });
    }

    // Resize hanya kalau image lebih besar dari max. fit:'inside' preserve
    // aspect ratio, withoutEnlargement:true cegah upscale gambar kecil.
    if (metadata.width > maxWidth || metadata.height > maxHeight) {
      pipeline = pipeline.resize(maxWidth, maxHeight, {
        fit: 'inside',
        withoutEnlargement: true,
      });
    }

    // Encode PNG dengan compression maximum.
    // - compressionLevel 9: max deflate compression (slower, smaller)
    // - adaptiveFiltering: lebih kompres untuk image dengan smooth gradient
    // - palette + quality 100: convert ke palette PNG bila warna terbatas
    //   (signature biasanya 2-4 warna → ~3-5x size reduction)
    const compressed = await pipeline
      .png({
        compressionLevel: 9,
        adaptiveFiltering: true,
        palette: true,
        quality: 100,
      })
      .toBuffer();

    // Get final dimensions setelah trim+resize
    const finalMeta = await sharp(compressed).metadata();

    return {
      buffer: compressed,
      mimeType: 'image/png',
      width: finalMeta.width || 0,
      height: finalMeta.height || 0,
      originalSize,
      compressedSize: compressed.length,
    };
  } catch (err) {
    // Best-effort: kalau gagal compress (format unsupported, buffer corrupt,
    // dll), log warning dan return original supaya upload tetap sukses.
    logger.warn(`[imageCompressor] Gagal compress, fallback ke buffer asli: ${err.message}`);
    return {
      buffer,
      mimeType: 'image/png',
      width: 0,
      height: 0,
      originalSize,
      compressedSize: originalSize,
    };
  }
}
