import { describe, it, expect } from "@jest/globals";
import { mapCreatedSignaturesForPdf } from "../../../src/utils/signatureMapper.js";

describe("signatureMapper.mapCreatedSignaturesForPdf", () => {
  const user = { name: "Indra Agustin", email: "indra@example.com" };
  const auditData = { ipAddress: "127.0.0.1" };
  const now = new Date("2026-12-18T10:34:40.000Z");

  it("tetap cocok meski PostgreSQL float8 memangkas digit ke-17 dibanding float64 JS", () => {
    const url = "https://s3.us-west-004.backblazeb2.com/WeSign/signatures/user/sig.png?X-Amz-Signature=abc";
    const inputSignatures = [
      {
        pageNumber: 1,
        positionX: 0.49702380952380953,
        positionY: 0.11153950216450215,
        width: 0.2,
        height: 0.08,
        signatureImageUrl: url,
      },
    ];
    const createdSignatures = [
      {
        id: "sig-row-1",
        pageNumber: 1,
        positionX: 0.4970238095238095,
        positionY: 0.1115395021645021,
        signatureImageUrl: url,
      },
    ];

    const mapped = mapCreatedSignaturesForPdf(inputSignatures, createdSignatures, {
      user,
      auditData,
      now,
    });

    expect(mapped).toHaveLength(1);
    expect(mapped[0].id).toBe("sig-row-1");
    expect(mapped[0].signerName).toBe("Indra Agustin");
    expect(mapped[0].signedAt).toEqual(now);
  });

  it("mempertahankan urutan input meski DB mengembalikan urutan terbalik dan koordinat berupa string", () => {
    const inputSignatures = [
      { pageNumber: "1", positionX: "0.1", positionY: "0.2", signatureImageUrl: "img-a" },
      { pageNumber: 2, positionX: 0.5, positionY: 0.75, signatureImageUrl: "img-b" },
    ];
    const createdSignatures = [
      { id: "row-2", pageNumber: 2, positionX: 0.5, positionY: 0.75, signatureImageUrl: "img-b" },
      { id: "row-1", pageNumber: 1, positionX: 0.1, positionY: 0.2, signatureImageUrl: "img-a" },
    ];

    const mapped = mapCreatedSignaturesForPdf(inputSignatures, createdSignatures, { user, auditData, now });
    expect(mapped.map((m) => m.id)).toEqual(["row-1", "row-2"]);
  });

  it("melempar error jika dua tanda tangan memiliki koordinat dan gambar identik", () => {
    const dup = [
      { pageNumber: 1, positionX: 0.25, positionY: 0.5, signatureImageUrl: "img-a" },
      { pageNumber: 1, positionX: 0.25, positionY: 0.5, signatureImageUrl: "img-a" },
    ];

    expect(() => mapCreatedSignaturesForPdf(dup, [
      { id: "r1", ...dup[0] },
      { id: "r2", ...dup[1] },
    ])).toThrow(/duplikat/i);
  });
});
