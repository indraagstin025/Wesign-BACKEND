/**
 * @file workerErrorMapper.test.js
 * @description Unit test untuk `mapWorkerError` (Phase 6b).
 *
 * Mapper ini krusial: salah klasifikasi → job permanent yang seharusnya
 * retryable, atau retry loop tak berkesudahan untuk error fatal.
 *
 * Cakupan:
 * - Worker-plumbing codes: WORKER_TIMEOUT, WORKER_CRASH, BACKBLAZE_TIMEOUT
 * - BaseError codes → permanent map (encrypted, missing data, revision limit, dll)
 * - Heuristik transient tanpa code: AbortError, /timeout/, DNS, network reset
 * - Prisma transient codes (P1001/P1008/P1017)
 * - Wrapped DatabaseError dengan message hint (regression test untuk Phase 4)
 * - PDF_ENCRYPTED heuristic untuk error string non-BaseError
 * - PDF_INVALID heuristic
 * - Default fallback → unknown + permanent
 */

import { mapWorkerError } from "../../src/errors/workerErrorMapper.js";

const expectMap = (input, expected) => {
  const r = mapWorkerError(input);
  expect(r).toMatchObject(expected);
};

describe("workerErrorMapper — worker plumbing codes", () => {
  it.each([
    ["WORKER_TIMEOUT"],
    ["WORKER_CRASH"],
    ["BACKBLAZE_TIMEOUT"],
    ["BACKBLAZE_DNS_ERROR"],
    ["DATABASE_TIMEOUT"],
  ])("%s → transient retryable", (code) => {
    expectMap({ code, message: `case ${code}` }, {
      errorCode: code,
      transient: true,
    });
  });
});

describe("workerErrorMapper — BaseError → permanent map", () => {
  it("ENCRYPTED_FILE_NOT_ALLOWED → PDF_ENCRYPTED", () => {
    expectMap(
      { code: "ENCRYPTED_FILE_NOT_ALLOWED", message: "PDF encrypted." },
      { errorCode: "PDF_ENCRYPTED", transient: false },
    );
  });

  it("DOCUMENT_NOT_FOUND → DOCUMENT_NOT_FOUND (mapped same)", () => {
    expectMap(
      { code: "DOCUMENT_NOT_FOUND" },
      { errorCode: "DOCUMENT_NOT_FOUND", transient: false },
    );
  });

  it("VERSION_FOR_SIGNATURE_NOT_FOUND → DOCUMENT_NOT_FOUND", () => {
    expectMap(
      { code: "VERSION_FOR_SIGNATURE_NOT_FOUND" },
      { errorCode: "DOCUMENT_NOT_FOUND", transient: false },
    );
  });

  it("MISSING_SIGNATURE_DATA → SIGNATURE_CONFIG_MISSING", () => {
    expectMap(
      { code: "MISSING_SIGNATURE_DATA" },
      { errorCode: "SIGNATURE_CONFIG_MISSING", transient: false },
    );
  });

  it("DOCUMENT_REVISION_LIMIT_REACHED → REVISION_LIMIT_REACHED", () => {
    expectMap(
      { code: "DOCUMENT_REVISION_LIMIT_REACHED" },
      { errorCode: "REVISION_LIMIT_REACHED", transient: false },
    );
  });

  it.each([
    "UNAUTHORIZED_DOCUMENT_ACCESS",
    "UNAUTHORIZED_SIGNATURE_ACCESS",
    "DOCUMENT_FORBIDDEN",
  ])("%s → UNAUTHORIZED", (code) => {
    expectMap({ code }, { errorCode: "UNAUTHORIZED", transient: false });
  });

  it("PACKAGE_ALL_ITEMS_FAILED → PACKAGE_ALL_ITEMS_FAILED (permanent)", () => {
    expectMap(
      { code: "PACKAGE_ALL_ITEMS_FAILED" },
      { errorCode: "PACKAGE_ALL_ITEMS_FAILED", transient: false },
    );
  });
});

describe("workerErrorMapper — heuristik transient tanpa code", () => {
  it("AbortError → BACKBLAZE_TIMEOUT transient", () => {
    expectMap(
      { name: "AbortError", message: "aborted" },
      { errorCode: "BACKBLAZE_TIMEOUT", transient: true },
    );
  });

  it("message berisi 'timeout' → BACKBLAZE_TIMEOUT", () => {
    expectMap(
      { message: "Connection timeout while uploading." },
      { errorCode: "BACKBLAZE_TIMEOUT", transient: true },
    );
  });

  it("DNS error (getaddrinfo / ENOTFOUND / EAI_AGAIN) → BACKBLAZE_DNS_ERROR", () => {
    expectMap(
      { message: "getaddrinfo ENOTFOUND s3.backblazeb2.com" },
      { errorCode: "BACKBLAZE_DNS_ERROR", transient: true },
    );
    expectMap(
      { message: "EAI_AGAIN: temporary failure in name resolution" },
      { errorCode: "BACKBLAZE_DNS_ERROR", transient: true },
    );
  });

  it("network reset → BACKBLAZE_TIMEOUT transient", () => {
    expectMap(
      { message: "ECONNRESET" },
      { errorCode: "BACKBLAZE_TIMEOUT", transient: true },
    );
    expectMap(
      { message: "ECONNREFUSED 127.0.0.1:9999" },
      { errorCode: "BACKBLAZE_TIMEOUT", transient: true },
    );
    expectMap(
      { message: "EHOSTUNREACH" },
      { errorCode: "BACKBLAZE_TIMEOUT", transient: true },
    );
    expectMap(
      { message: "Network glitch" },
      { errorCode: "BACKBLAZE_TIMEOUT", transient: true },
    );
  });
});

describe("workerErrorMapper — Prisma transient codes", () => {
  it.each(["P1001", "P1008", "P1017"])("%s → DATABASE_TIMEOUT transient", (code) => {
    expectMap(
      { code, message: `Prisma ${code} occurred` },
      { errorCode: "DATABASE_TIMEOUT", transient: true },
    );
  });
});

describe("workerErrorMapper — wrapped CommonError.DatabaseError (Phase 4)", () => {
  it("DATABASE_ERROR + message memuat 'P1001' → DATABASE_TIMEOUT transient", () => {
    expectMap(
      { code: "DATABASE_ERROR", message: "Wrapped: P1001 server unreachable" },
      { errorCode: "DATABASE_TIMEOUT", transient: true },
    );
  });

  it("DATABASE_ERROR + message memuat 'connection pool' → transient", () => {
    // Sengaja tanpa kata 'timeout' supaya heuristik /timeout/ di
    // branch 3 tidak match dulu — kita ingin verifikasi branch 4b
    // (DATABASE_ERROR wrapper) yang menangani.
    expectMap(
      { code: "DATABASE_ERROR", message: "Connection pool exhausted" },
      { errorCode: "DATABASE_TIMEOUT", transient: true },
    );
  });

  it("DATABASE_ERROR + message memuat \"can't reach\" → transient", () => {
    expectMap(
      { code: "DATABASE_ERROR", message: "Can't reach database server" },
      { errorCode: "DATABASE_TIMEOUT", transient: true },
    );
  });

  it("DATABASE_ERROR + message generik (tanpa hint connection/timeout) → permanent default", () => {
    // Tanpa hint, tidak boleh diklasifikasikan transient.
    const r = mapWorkerError({
      code: "DATABASE_ERROR",
      message: "Unique constraint violation",
    });
    expect(r.errorCode).toBe("UNKNOWN_ERROR");
    expect(r.transient).toBe(false);
  });
});

describe("workerErrorMapper — heuristik PDF", () => {
  it("encrypted di message tanpa code → PDF_ENCRYPTED permanent", () => {
    expectMap(
      { message: "PDF is encrypted" },
      { errorCode: "PDF_ENCRYPTED", transient: false },
    );
  });

  it("'invalid pdf' → PDF_INVALID permanent", () => {
    expectMap(
      { message: "Invalid PDF file structure" },
      { errorCode: "PDF_INVALID", transient: false },
    );
  });

  it("'cannot read pdf' → PDF_INVALID permanent", () => {
    expectMap(
      { message: "Cannot read pdf at offset 100" },
      { errorCode: "PDF_INVALID", transient: false },
    );
  });

  it("'malformed pdf' → PDF_INVALID permanent", () => {
    expectMap(
      { message: "Malformed pdf header" },
      { errorCode: "PDF_INVALID", transient: false },
    );
  });
});

describe("workerErrorMapper — fallback", () => {
  it("null err → unknown permanent", () => {
    const r = mapWorkerError(null);
    expect(r.errorCode).toBe("UNKNOWN_ERROR");
    expect(r.transient).toBe(false);
  });

  it("err tanpa pattern dikenali → unknown permanent", () => {
    const r = mapWorkerError({ message: "Foo bar baz" });
    expect(r.errorCode).toBe("UNKNOWN_ERROR");
    expect(r.transient).toBe(false);
  });

  it("err tanpa pattern dikenali → menggunakan pesan fallback generik yang aman", () => {
    const r = mapWorkerError({ message: "Specific message" });
    expect(r.errorMessage).toBe("Terjadi kesalahan internal pada sistem saat memproses dokumen.");
  });

  it("err.message kosong → menggunakan pesan fallback generik yang aman", () => {
    const r = mapWorkerError({});
    expect(r.errorMessage).toBe("Terjadi kesalahan internal pada sistem saat memproses dokumen.");
  });
});
