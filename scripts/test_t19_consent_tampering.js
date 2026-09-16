import { v4 } from "uuid";
import { PrismaClient } from "@prisma/client";
import { GroupDocumentSignatureSigningUseCases } from "../src/application/group-documents/GroupDocumentSignatureSigningUseCases.js";

const prisma = new PrismaClient();

// Mock dependencies
const mockAuditService = { log: async () => {} };
const mockSignatureAssetRepository = { findActiveDefaultByUserIdAndType: async () => ({ id: v4() }) };
const mockDocumentRepository = { 
  findById: async () => ({ id: "doc-1", groupId: "group-1", currentVersionId: "ver-1", status: "pending", title: "Test Doc" }),
  findByIdSimple: async () => ({ id: "doc-1", groupId: "group-1", currentVersionId: "ver-1", status: "pending", title: "Test Doc" }) 
};
const mockVersionRepository = { findById: async () => ({ id: "ver-1" }) };
const mockGroupMemberRepository = { 
  findByGroupAndUserId: async () => ({ role: "signer" }),
  findAllAdminsByGroupId: async () => []
};
const mockGroupDocumentSignerRepository = {
  findPendingByUserAndDoc: async () => ({ status: "PENDING", signatureGroup: null, id: "req-1" }),
  findByUserAndDoc: async () => ({ status: "PENDING", signatureGroup: null, id: "req-1" }),
  updateGroupDocumentSignerStatus: async () => {},
  countPendingSigners: async () => 0
};
const mockPdfService = { burnSignaturesGroup: async () => ({ publicUrl: "http", signedFileHash: "h", auditTrailBuffer: Buffer.from("a") }) };
const mockFileStorage = { uploadBuffer: async () => "http" };

// Capture the payload passed to signWithTransaction
let capturedCreatePayload = null;
const mockGroupSignatureRepository = {
  findBySignerAndVersion: async () => null,
  signWithTransaction: async ({ payload }) => {
    capturedCreatePayload = payload;
    return { finalSignature: { id: v4(), ...payload }, pendingCount: 0 };
  }
};

const context = {
  groupDocumentSignerRepository: mockGroupDocumentSignerRepository,
  groupSignatureRepository: mockGroupSignatureRepository,
  documentRepository: mockDocumentRepository,
  versionRepository: mockVersionRepository,
  groupMemberRepository: mockGroupMemberRepository,
  signatureAssetRepository: mockSignatureAssetRepository,
  pdfService: mockPdfService,
  fileStorage: mockFileStorage,
  auditService: mockAuditService,
  hasher: { sha256Hex: () => "hash" },
  emailNotificationService: { sendGroupDocumentCompletedEmail: async () => {} },
  notificationService: null,
  _validateSignatureImageUrl: () => {},
  _emitToGroup: () => {},
};

const useCases = new GroupDocumentSignatureSigningUseCases(context);
useCases._emitToGroup = () => {};

async function run() {
  console.log("Menjalankan test Consent Tampering...");

  try {
    const maliciousTimestamp = "1990-01-01T00:00:00Z";
    const maliciousText = "Saya berhak memiliki semua harta perusahaan ini.";

    await useCases.signDocument("user-1", "doc-1", { consentText: maliciousText, consentTimestamp: maliciousTimestamp, signatureImageUrl: "http", pageNumber: 1, positionX: 0, positionY: 0 }, { ipAddress: "127.0.0.1", userAgent: "Test" }, {});

    if (!capturedCreatePayload) {
      throw new Error("Repository createGroupSignature tidak terpanggil.");
    }

    const { consentText, consentTimestamp } = capturedCreatePayload;
    console.log("Captured consentText:", consentText);
    console.log("Captured consentTimestamp:", consentTimestamp);

    if (consentText === maliciousText || consentTimestamp.toISOString() === maliciousTimestamp) {
      console.error("❌ [FAIL] Payload klien berhasil memanipulasi consent!");
      process.exit(1);
    }

    const currentYear = new Date().getFullYear();
    if (consentTimestamp.getFullYear() === currentYear && consentText.includes("secara elektronik")) {
      console.log("✅ [PASS] Server berhasil membatalkan tampering dan menggunakan nilai server-side otoritatif.");
    } else {
      console.error("❌ [FAIL] Data consent yang tersimpan aneh:", { consentText, consentTimestamp });
      process.exit(1);
    }

  } catch (err) {
    console.error("❌ [FAIL] Terjadi error:", err);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

run();
