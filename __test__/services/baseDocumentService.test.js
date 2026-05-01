/**
 * Unit Tests for BaseDocumentService — fokus pada FIX #42 (security:
 * `_verifyAccess` `isPersonalSigner` false-positive) dan FIX #44 (admin
 * grup branch dipakai bila `groupMemberRepository` di-inject).
 */

import { jest } from "@jest/globals";

jest.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({}), { virtual: true });
jest.mock("../../src/utils/pdfValidator.js", () => ({
  isPdfEncrypted: jest.fn().mockResolvedValue(false),
  isPdfImageOnly: jest.fn().mockResolvedValue(false),
}));

import { BaseDocumentService } from "../../src/services/baseDocumentService.js";
import DocumentError from "../../src/errors/DocumentError.js";

describe("BaseDocumentService._verifyAccess — security & admin grup", () => {
  const owner = "owner-1";
  const signer = "signer-1";
  const stranger = "stranger-1";
  const admin = "admin-1";
  const groupId = "group-1";

  let service;
  let mockGroupMemberRepository;

  beforeEach(() => {
    mockGroupMemberRepository = {
      findByGroupAndUser: jest.fn().mockResolvedValue(null),
    };
    service = new BaseDocumentService({}, {}, mockGroupMemberRepository);
  });

  // ----- FIX #42 ---------------------------------------------------

  describe("[FIX #42] isPersonalSigner harus filter signerId === userId", () => {
    it("Owner langsung lolos (kontrol)", async () => {
      const doc = { userId: owner, versions: [], signerRequests: [] };
      await expect(service._verifyAccess(doc, owner)).resolves.toBeUndefined();
    });

    it("Stranger TIDAK boleh lolos hanya karena dokumen ada signature user lain (versions[].signaturesPersonal)", async () => {
      const doc = {
        userId: owner,
        versions: [
          { signaturesPersonal: [{ signerId: signer }] }, // signer lain
        ],
        signerRequests: [],
      };
      await expect(service._verifyAccess(doc, stranger, "denied")).rejects.toBeInstanceOf(
        DocumentError
      );
    });

    it("Stranger TIDAK boleh lolos hanya karena dokumen ada signature user lain (currentVersion.signaturesPersonal)", async () => {
      const doc = {
        userId: owner,
        currentVersion: { signaturesPersonal: [{ signerId: signer }] },
        signerRequests: [],
      };
      await expect(service._verifyAccess(doc, stranger, "denied")).rejects.toBeInstanceOf(
        DocumentError
      );
    });

    it("Signer asli lolos pada versions[].signaturesPersonal", async () => {
      const doc = {
        userId: owner,
        versions: [{ signaturesPersonal: [{ signerId: signer }] }],
        signerRequests: [],
      };
      await expect(service._verifyAccess(doc, signer)).resolves.toBeUndefined();
    });

    it("Signer asli lolos pada currentVersion.signaturesPersonal", async () => {
      const doc = {
        userId: owner,
        currentVersion: { signaturesPersonal: [{ signerId: signer }] },
        signerRequests: [],
      };
      await expect(service._verifyAccess(doc, signer)).resolves.toBeUndefined();
    });

    it("Tidak crash bila versions / signaturesPersonal kosong / undefined", async () => {
      const doc1 = { userId: owner, signerRequests: [] };
      await expect(service._verifyAccess(doc1, stranger, "denied")).rejects.toBeInstanceOf(
        DocumentError
      );

      const doc2 = { userId: owner, versions: [], signerRequests: [] };
      await expect(service._verifyAccess(doc2, stranger, "denied")).rejects.toBeInstanceOf(
        DocumentError
      );

      const doc3 = { userId: owner, versions: [{}], signerRequests: [] };
      await expect(service._verifyAccess(doc3, stranger, "denied")).rejects.toBeInstanceOf(
        DocumentError
      );
    });

    it("Group signer (signerRequests) tetap lolos", async () => {
      const doc = {
        userId: owner,
        groupId,
        versions: [],
        signerRequests: [{ userId: signer }],
      };
      await expect(service._verifyAccess(doc, signer)).resolves.toBeUndefined();
    });
  });

  // ----- FIX #44 ---------------------------------------------------

  describe("[FIX #44] admin grup branch aktif ketika groupMemberRepository di-inject", () => {
    it("Admin grup lolos meski bukan owner / signer", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        userId: admin,
        groupId,
        role: "admin_group",
      });

      const doc = { userId: owner, groupId, signerRequests: [], versions: [] };
      await expect(service._verifyAccess(doc, admin)).resolves.toBeUndefined();
      expect(mockGroupMemberRepository.findByGroupAndUser).toHaveBeenCalledWith(groupId, admin);
    });

    it("Member non-admin TIDAK lolos via cabang admin grup", async () => {
      mockGroupMemberRepository.findByGroupAndUser.mockResolvedValueOnce({
        userId: stranger,
        groupId,
        role: "member",
      });

      const doc = { userId: owner, groupId, signerRequests: [], versions: [] };
      await expect(service._verifyAccess(doc, stranger, "denied")).rejects.toBeInstanceOf(
        DocumentError
      );
    });

    it("Bila groupMemberRepository == null, cabang admin grup di-skip & user akan ditolak", async () => {
      const serviceNoRepo = new BaseDocumentService({}, {}, null);
      const doc = { userId: owner, groupId, signerRequests: [], versions: [] };

      await expect(serviceNoRepo._verifyAccess(doc, admin, "denied")).rejects.toBeInstanceOf(
        DocumentError
      );
    });

    it("Cabang admin grup tidak dipanggil bila document.groupId tidak ada", async () => {
      const doc = { userId: owner, groupId: null, signerRequests: [], versions: [] };
      await expect(service._verifyAccess(doc, admin, "denied")).rejects.toBeInstanceOf(
        DocumentError
      );
      expect(mockGroupMemberRepository.findByGroupAndUser).not.toHaveBeenCalled();
    });
  });
});
