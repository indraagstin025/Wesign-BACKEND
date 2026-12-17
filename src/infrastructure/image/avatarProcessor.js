import sharp from "sharp";
import CommonError from "../../errors/CommonError.js";
import { AVATAR_LIMITS } from "../../config/constants.js";

const SUPPORTED_INPUT_FORMATS = new Set(["jpeg", "png", "webp"]);

/**
 * Memproses avatar secara fail-closed.
 *
 * Buffer asli tidak pernah disimpan. sharp dipakai untuk:
 * - memastikan isi file benar-benar gambar raster;
 * - menolak gambar dengan dimensi/pixel berlebihan (decompression bomb);
 * - membuang metadata EXIF/GPS dengan re-encode;
 * - menormalkan orientasi dan ukuran output.
 *
 * Jika sharp gagal, upload ditolak. Tidak ada fallback ke buffer asli.
 *
 * @param {Buffer} buffer
 * @returns {Promise<{ buffer: Buffer, mimetype: string, extension: string, width: number, height: number }>}
 */
export async function processAvatar(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw CommonError.BadRequest("File avatar tidak valid atau kosong.");
  }

  if (buffer.length > AVATAR_LIMITS.MAX_FILE_SIZE) {
    throw CommonError.BadRequest(
      `Ukuran avatar melebihi batas maksimal ${Math.round(AVATAR_LIMITS.MAX_FILE_SIZE / (1024 * 1024))} MB.`,
    );
  }

  let metadata;
  try {
    metadata = await sharp(buffer, {
      failOn: "error",
      limitInputPixels:
        AVATAR_LIMITS.MAX_INPUT_DIMENSION * AVATAR_LIMITS.MAX_INPUT_DIMENSION,
    }).metadata();
  } catch {
    throw CommonError.BadRequest("File avatar bukan gambar yang valid.");
  }

  if (!metadata.format || !SUPPORTED_INPUT_FORMATS.has(metadata.format)) {
    throw CommonError.BadRequest("Format avatar harus JPG, PNG, atau WEBP.");
  }

  if (
    !metadata.width ||
    !metadata.height ||
    metadata.width > AVATAR_LIMITS.MAX_INPUT_DIMENSION ||
    metadata.height > AVATAR_LIMITS.MAX_INPUT_DIMENSION
  ) {
    throw CommonError.BadRequest(
      `Dimensi avatar melebihi batas maksimal ${AVATAR_LIMITS.MAX_INPUT_DIMENSION}x${AVATAR_LIMITS.MAX_INPUT_DIMENSION} piksel.`,
    );
  }

  try {
    const outputBuffer = await sharp(buffer, {
      failOn: "error",
      limitInputPixels:
        AVATAR_LIMITS.MAX_INPUT_DIMENSION * AVATAR_LIMITS.MAX_INPUT_DIMENSION,
    })
      .rotate()
      .resize({
        width: AVATAR_LIMITS.OUTPUT_DIMENSION,
        height: AVATAR_LIMITS.OUTPUT_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({
        quality: AVATAR_LIMITS.OUTPUT_QUALITY,
        effort: 4,
      })
      .toBuffer();

    const outputMetadata = await sharp(outputBuffer).metadata();

    return {
      buffer: outputBuffer,
      mimetype: "image/webp",
      extension: "webp",
      width: outputMetadata.width,
      height: outputMetadata.height,
    };
  } catch {
    throw CommonError.BadRequest("Avatar gagal diproses. Gunakan gambar JPG, PNG, atau WEBP yang valid.");
  }
}

export default processAvatar;
