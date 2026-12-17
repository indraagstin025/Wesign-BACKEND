import { jest } from "@jest/globals";

jest.mock("../../../../src/lib/cache.js", () => ({
  invalidate: jest.fn().mockResolvedValue(undefined),
  cacheAside: jest.fn((_k, fn) => fn()),
}));

jest.mock("../../../../src/infrastructure/image/imageCompressor.js", () => ({
  compressSignatureAsset: jest.fn(async (buf) => ({
    buffer: buf,
    mimeType: "image/png",
    originalSize: buf.length,
    compressedSize: buf.length,
  })),
}));

import { SignatureAssetUseCases } from "../../../../src/application/signature-assets/SignatureAssetUseCases.js";
import { invalidate } from "../../../../src/lib/cache.js";

describe("SignatureAssetUseCases (PA-03)", () => {
  let repo;
  let fileStorage;
  let useCases;

  const userId = "11111111-1111-4111-8111-111111111111";
  // PNG header valid + padding
  const validPngBase64 = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString("base64")}`;

  beforeEach(() => {
    jest.clearAllMocks();
    repo = {
      countByUserAndType: jest.fn().mockResolvedValue(0),
      findByStorageKey: jest.fn().mockResolvedValue(null),
      createWithDefault: jest.fn().mockImplementation(async (data) => ({ id: "asset-1", ...data })),
      findByUser: jest.fn().mockResolvedValue([]),
      findById: jest.fn(),
      setDefault: jest.fn(),
      delete: jest.fn().mockResolvedValue({ count: 1 }),
    };
    fileStorage = {
      uploadFile: jest.fn().mockResolvedValue("signatures/key.png"),
      getSignedUrl: jest.fn().mockResolvedValue("https://cdn.test/key.png"),
      deleteFile: jest.fn().mockResolvedValue(true),
    };
    useCases = new SignatureAssetUseCases(repo, fileStorage);
  });

  it("uploadAsset berhasil untuk PNG valid dan meneruskan maxQuota ke createWithDefault", async () => {
    const asset = await useCases.uploadAsset(userId, {
      image: validPngBase64,
      type: "signature",
      label: "TTD Utama",
      isDefault: true,
    });

    expect(fileStorage.uploadFile).toHaveBeenCalledTimes(1);
    expect(repo.createWithDefault).toHaveBeenCalledWith(
      expect.objectContaining({
        userId,
        type: "signature",
        isDefault: true,
      }),
      true,
      10,
    );
    expect(asset.id).toBe("asset-1");
  });

  it("uploadAsset menolak file palsu yang header magic bytes-nya bukan PNG/JPEG (PA-03)", async () => {
    const fakePng = `data:image/png;base64,${Buffer.from("<html>evil</html>").toString("base64")}`;

    await expect(
      useCases.uploadAsset(userId, { image: fakePng, type: "signature" }),
    ).rejects.toThrow("Isi file gambar tidak cocok");
    expect(fileStorage.uploadFile).not.toHaveBeenCalled();
  });

  it("uploadAsset menolak SVG yang mengandung <script> atau event handler on* XSS (PA-03)", async () => {
    const evilSvg1 = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64")}`;
    const evilSvg2 = `data:image/svg+xml;base64,${Buffer.from('<svg onload="fetch(1)"></svg>').toString("base64")}`;

    await expect(
      useCases.uploadAsset(userId, { image: evilSvg1, type: "stamp" }),
    ).rejects.toThrow("Konten SVG mengandung elemen/skrip berbahaya");

    await expect(
      useCases.uploadAsset(userId, { image: evilSvg2, type: "stamp" }),
    ).rejects.toThrow("Konten SVG mengandung elemen/skrip berbahaya");
  });

  it("uploadAsset mengizinkan SVG vektor bersih tanpa skrip", async () => {
    const cleanSvg = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0 L10 10"/></svg>').toString("base64")}`;

    const asset = await useCases.uploadAsset(userId, { image: cleanSvg, type: "stamp" });
    expect(asset.id).toBe("asset-1");
  });

  it("uploadAsset menolak gambar melebihi 2MB sebelum alokasi penuh", async () => {
    const oversized = `data:image/png;base64,${"A".repeat(3 * 1024 * 1024)}`;

    await expect(
      useCases.uploadAsset(userId, { image: oversized, type: "signature" }),
    ).rejects.toThrow("Ukuran gambar melebihi 2MB");
  });

  it("deleteAsset menolak akses lintas user (IDOR) dan menghapus DB sebelum storage", async () => {
    repo.findById.mockResolvedValue({
      id: "asset-99",
      userId: "other-user",
      storageKey: "signatures/other/k.png",
    });

    await expect(useCases.deleteAsset(userId, "asset-99")).rejects.toThrow("tidak memiliki akses");
    expect(repo.delete).not.toHaveBeenCalled();

    // Uji urutan DB-first: jika DB delete gagal, storage tidak terhapus
    repo.findById.mockResolvedValue({
      id: "asset-1",
      userId,
      storageKey: "signatures/u/k.png",
    });
    repo.delete.mockRejectedValueOnce(new Error("DB timeout"));

    await expect(useCases.deleteAsset(userId, "asset-1")).rejects.toThrow("DB timeout");
    expect(fileStorage.deleteFile).not.toHaveBeenCalled();

    // Uji sukses: DB hapus -> storage hapus -> invalidate cache
    repo.delete.mockResolvedValueOnce({ count: 1 });
    const res = await useCases.deleteAsset(userId, "asset-1");
    expect(res.message).toContain("berhasil dihapus");
    expect(fileStorage.deleteFile).toHaveBeenCalledWith("signatures/u/k.png");
    expect(invalidate).toHaveBeenCalledWith("signurl:asset:signatures/u/k.png");
  });
});
