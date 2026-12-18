import { Writable } from "node:stream";
import { describe, it, expect, jest } from "@jest/globals";
import {
  PackageArchiveUseCases,
  safeArchiveName,
} from "../../../../src/application/packages/PackageArchiveUseCases.js";

const makePkg = (overrides = {}) => ({
  id: "pkg-1",
  title: "Paket Kontrak",
  status: "completed",
  documents: [
    {
      order: 2,
      docVersion: { url: "signed/b.pdf", auditTrailUrl: "audit/b.pdf", document: { title: "../../etc/passwd" } },
    },
    {
      order: 1,
      docVersion: { url: "signed/a.pdf", auditTrailUrl: null, document: { title: "Kontrak A.pdf" } },
    },
  ],
  ...overrides,
});

const makeUseCases = (pkg, files = {}) => {
  const fileStorage = {
    downloadFileAsBuffer: jest.fn(async (key) => Buffer.from(files[key] || `PDF:${key}`)),
  };
  const getPackageDetails = jest.fn().mockResolvedValue(pkg);
  return { useCases: new PackageArchiveUseCases({ fileStorage, getPackageDetails }), fileStorage, getPackageDetails };
};

describe("PackageArchiveUseCases", () => {
  it("safeArchiveName membuang path traversal dan ekstensi pdf", () => {
    expect(safeArchiveName("../../etc/passwd")).not.toMatch(/[\\/]/);
    expect(safeArchiveName("Kontrak A.pdf")).toBe("Kontrak A");
    expect(safeArchiveName("", "fallback")).toBe("fallback");
  });

  it("menolak paket yang belum completed", async () => {
    const { useCases } = makeUseCases(makePkg({ status: "draft" }));
    await expect(useCases.prepareArchive("pkg-1", "user-1")).rejects.toThrow(/belum selesai/);
  });

  it("menyusun entry terurut dengan nama aman dan audit trail terpisah", async () => {
    const { useCases } = makeUseCases(makePkg());
    const { zipName, entries } = await useCases.prepareArchive("pkg-1", "user-1");

    expect(zipName).toBe("Paket Kontrak.zip");
    expect(entries.map((e) => e.name)).toEqual([
      "01_Kontrak A.pdf",
      expect.stringMatching(/^02_[^/\\]+\.pdf$/),
      expect.stringMatching(/^audit-trails\/02_[^/\\]+_AuditTrail\.pdf$/),
    ]);
    expect(entries.every((e) => !e.name.includes(".."))).toBe(true);
  });

  it("streamArchive menghasilkan ZIP valid (signature PK) berisi semua file", async () => {
    const { useCases, fileStorage } = makeUseCases(makePkg());
    const { entries } = await useCases.prepareArchive("pkg-1", "user-1");

    const chunks = [];
    const output = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk);
        cb();
      },
    });

    await useCases.streamArchive(entries, output);
    const zip = Buffer.concat(chunks);

    expect(zip.subarray(0, 2).toString()).toBe("PK");
    expect(fileStorage.downloadFileAsBuffer).toHaveBeenCalledTimes(3);
    expect(zip.includes(Buffer.from("PDF:signed/a.pdf"))).toBe(true);
    expect(zip.includes(Buffer.from("PDF:audit/b.pdf"))).toBe(true);
  });
});
