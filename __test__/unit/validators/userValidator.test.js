import { validationResult } from "express-validator";
import { userValidation } from "../../../src/validators/userValidator.js";

const runValidation = async (chain, body, extra = {}) => {
  const req = {
    body,
    params: {},
    query: {},
    headers: {},
    ...extra,
  };

  for (const middleware of chain) {
    await new Promise((resolve, reject) => {
      middleware(req, {}, (error) => (error ? reject(error) : resolve()));
    });
  }

  return validationResult(req);
};

describe("userValidator - allowlist, batas, dan sanitasi", () => {
  it("menolak field sensitif dan field asing pada update profil", async () => {
    const result = await runValidation(userValidation.updateProfile, {
      name: "Nama",
      isSuperAdmin: true,
      userStatus: "SUSPENDED",
    });

    expect(result.isEmpty()).toBe(false);
    expect(result.array().map((error) => error.msg).join(" ")).toContain(
      "Field tidak diizinkan",
    );
  });

  it("menerima company dan mempertahankan karakter khusus apa adanya", async () => {
    const body = { name: "O'Brien & Co", company: "PT Contoh & Rekan" };
    const result = await runValidation(userValidation.updateProfile, body);

    expect(result.isEmpty()).toBe(true);
    expect(body.name).toBe("O'Brien & Co");
    expect(body.company).toBe("PT Contoh & Rekan");
  });

  it("menolak update profil tanpa data dan tanpa file", async () => {
    const result = await runValidation(userValidation.updateProfile, {});

    expect(result.isEmpty()).toBe(false);
    expect(result.array()[0].msg).toContain("Tidak ada data yang dikirim");
  });

  it("menerima update profil hanya dengan file", async () => {
    const result = await runValidation(
      userValidation.updateProfile,
      {},
      { file: { buffer: Buffer.from("x") } },
    );

    expect(result.isEmpty()).toBe(true);
  });

  it("menolak tourKey yang tidak sesuai format dan field tambahan", async () => {
    const invalidKey = await runValidation(userValidation.tourProgress, {
      tourKey: "Tour Dengan Spasi",
    });
    const extraField = await runValidation(userValidation.tourProgress, {
      tourKey: "document_tour",
      extra: true,
    });

    expect(invalidKey.isEmpty()).toBe(false);
    expect(extraField.isEmpty()).toBe(false);
  });

  it("menerima tourKey valid", async () => {
    const result = await runValidation(userValidation.tourProgress, {
      tourKey: "document_creation_tour",
    });

    expect(result.isEmpty()).toBe(true);
  });

  it("membatasi panjang laporan dan menolak karakter kontrol", async () => {
    const tooLong = await runValidation(userValidation.createReport, {
      title: "Judul",
      description: "x".repeat(5001),
    });
    const controlChar = await runValidation(userValidation.createReport, {
      title: "Judul",
      description: "baris\u0000rusak",
    });

    expect(tooLong.isEmpty()).toBe(false);
    expect(controlChar.isEmpty()).toBe(false);
  });

  it("menyimpan teks laporan seperti <script> sebagai teks biasa", async () => {
    const body = {
      title: "<script>alert(1)</script>",
      description: "Laporan berisi <b>markup</b>",
    };
    const result = await runValidation(userValidation.createReport, body);

    expect(result.isEmpty()).toBe(true);
    expect(body.title).toBe("<script>alert(1)</script>");
  });
});
