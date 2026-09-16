import { normalizeEmail } from "../../../src/utils/emailHelper.js";
import CommonError from "../../../src/errors/CommonError.js";

describe("emailHelper — normalizeEmail", () => {
  it("mengubah huruf besar dan campuran menjadi lowercase", () => {
    expect(normalizeEmail("User@Example.COM")).toBe("user@example.com");
    expect(normalizeEmail("JOHN.DOE@GMAIL.COM")).toBe("john.doe@gmail.com");
    expect(normalizeEmail("Admin.WesigN@Perusahaan.Co.ID")).toBe("admin.wesign@perusahaan.co.id");
  });

  it("menghapus spasi di awal dan akhir email (trim)", () => {
    expect(normalizeEmail("   user@example.com   ")).toBe("user@example.com");
    expect(normalizeEmail("\t\nuser@example.com\n")).toBe("user@example.com");
  });

  it("menolak email yang mengandung spasi di bagian dalam (internal whitespace)", () => {
    expect(() => normalizeEmail("user name@example.com")).toThrow(CommonError);
    expect(() => normalizeEmail("user@exam ple.com")).toThrow(CommonError);
    expect(() => normalizeEmail("user @example.com")).toThrow(CommonError);
    expect(() => normalizeEmail("user@ example.com")).toThrow(CommonError);
  });

  it("menolak email dengan format RFC tidak valid atau tanpa domain TLD yang benar", () => {
    expect(() => normalizeEmail("userexample.com")).toThrow(CommonError);
    expect(() => normalizeEmail("@example.com")).toThrow(CommonError);
    expect(() => normalizeEmail("user@")).toThrow(CommonError);
    expect(() => normalizeEmail("user@example")).toThrow(CommonError);
    expect(() => normalizeEmail("user@@example.com")).toThrow(CommonError);
    expect(() => normalizeEmail("user@sub@example.com")).toThrow(CommonError);
  });

  it("menolak email yang melebihi batas 254 karakter", () => {
    const longEmail = "a".repeat(250) + "@example.com";
    expect(() => normalizeEmail(longEmail)).toThrow(CommonError);
  });

  it("melempar CommonError.BadRequest jika email kosong saat required", () => {
    expect(() => normalizeEmail("")).toThrow(CommonError);
    expect(() => normalizeEmail("   ")).toThrow(CommonError);
    expect(() => normalizeEmail(null)).toThrow(CommonError);
    expect(() => normalizeEmail(undefined)).toThrow(CommonError);
  });

  it("mengembalikan null jika email kosong saat required: false", () => {
    expect(normalizeEmail(null, { required: false })).toBeNull();
    expect(normalizeEmail(undefined, { required: false })).toBeNull();
    expect(normalizeEmail("", { required: false })).toBeNull();
    expect(normalizeEmail("   ", { required: false })).toBeNull();
  });

  it("melempar error jika tipe data bukan string", () => {
    expect(() => normalizeEmail(12345)).toThrow(CommonError);
    expect(() => normalizeEmail({})).toThrow(CommonError);
    expect(() => normalizeEmail([])).toThrow(CommonError);
    expect(() => normalizeEmail(true)).toThrow(CommonError);
  });
});
