import sharp from "sharp";
import { processAvatar } from "../../../src/infrastructure/image/avatarProcessor.js";
import { AVATAR_LIMITS } from "../../../src/config/constants.js";

describe("avatarProcessor - re-encode fail-closed", () => {
  it("mengubah PNG valid menjadi WEBP dengan dimensi maksimal 512", async () => {
    const input = await sharp({
      create: {
        width: 1200,
        height: 800,
        channels: 3,
        background: { r: 10, g: 20, b: 30 },
      },
    })
      .png()
      .toBuffer();

    const result = await processAvatar(input);

    expect(result.mimetype).toBe("image/webp");
    expect(result.extension).toBe("webp");
    expect(result.width).toBeLessThanOrEqual(AVATAR_LIMITS.OUTPUT_DIMENSION);
    expect(result.height).toBeLessThanOrEqual(AVATAR_LIMITS.OUTPUT_DIMENSION);

    const metadata = await sharp(result.buffer).metadata();
    expect(metadata.format).toBe("webp");
  });

  it("menolak buffer yang bukan gambar valid", async () => {
    await expect(processAvatar(Buffer.from("bukan gambar"))).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("menolak gambar dengan dimensi melebihi batas", async () => {
    const input = await sharp({
      create: {
        width: AVATAR_LIMITS.MAX_INPUT_DIMENSION + 1,
        height: 1,
        channels: 3,
        background: { r: 0, g: 0, b: 0 },
      },
    })
      .png()
      .toBuffer();

    await expect(processAvatar(input)).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("menolak buffer kosong", async () => {
    await expect(processAvatar(Buffer.alloc(0))).rejects.toMatchObject({
      statusCode: 400,
    });
  });
});
