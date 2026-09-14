// scripts/test_t07_document_version_workflow.js
import 'dotenv/config';
import crypto from 'crypto';
import { getPrisma } from '../src/config/prismaClient.js';
import { applySoftDeleteExtension } from '../src/infrastructure/prisma/softDeleteMiddleware.js';
import PrismaDocumentRepository from '../src/repository/prisma/PrismaDocumentRepository.js';
import { PrismaVersionRepository } from '../src/repository/prisma/PrismaVersionRepository.js';
import PrismaGroupDocumentWorkflowRepository from '../src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js';

const basePrisma = getPrisma();
const prisma = applySoftDeleteExtension(basePrisma);

const docRepo = new PrismaDocumentRepository(prisma);
const versionRepo = new PrismaVersionRepository(prisma);
const workflowRepo = new PrismaGroupDocumentWorkflowRepository(prisma);

const uniqueSuffix = Date.now();
const TEST_EMAIL = `doc_tester_${uniqueSuffix}@example.com`;
let testUserId = null;
let testGroupId = null;
const createdDocIds = [];

async function runDocumentWorkflowTests() {
  console.log("\n=======================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-07: DOCUMENT, VERSION & WORKFLOW");
  console.log("=======================================================\n");

  let passedCount = 0;
  const totalTests = 7;

  // Setup User & Group
  testUserId = crypto.randomUUID();
  await basePrisma.user.create({
    data: {
      id: testUserId,
      email: TEST_EMAIL,
      name: "Doc Tester",
      password: "DummyPassword123!",
      userStatus: "ACTIVE",
      isVerified: true,
    },
  });

  const group = await basePrisma.group.create({
    data: {
      name: `Test Group ${uniqueSuffix}`,
      adminId: testUserId,
      members: {
        create: {
          userId: testUserId,
          role: "admin_group",
        },
      },
    },
  });
  testGroupId = group.id;

  let doc1 = null;
  let v1 = null;
  let v2 = null;

  // -------------------------------------------------------------
  // TEST 1: HAPPY PATH - Buat Dokumen dengan Versi Pertama (v1)
  // -------------------------------------------------------------
  try {
    console.log("▶ [TEST 1] Happy Path: Membuat Dokumen baru beserta Versi Pertama (v1)...");
    const hashV1 = crypto.randomBytes(32).toString("hex");
    const storageKeyV1 = `documents/${uniqueSuffix}/v1.pdf`;

    doc1 = await docRepo.createWithFirstVersion(
      testUserId,
      `Personal Doc ${uniqueSuffix}`,
      "https://storage.example.com/v1.pdf",
      hashV1,
      "General",
      { storageKey: storageKeyV1, fileSize: 102400, pageCount: 3 }
    );
    createdDocIds.push(doc1.id);

    if (!doc1.id || !doc1.currentVersionId) {
      throw new Error("Dokumen tidak mengembalikan ID atau currentVersionId.");
    }

    v1 = doc1.currentVersion;
    if (!v1) throw new Error("currentVersion tidak disertakan dalam response.");
    if (v1.versionNumber !== 1) {
      throw new Error(`versionNumber awal harus 1, didapat: ${v1.versionNumber}`);
    }
    if (v1.storageKey !== storageKeyV1) {
      throw new Error(`storageKey tidak tersimpan. Diharapkan ${storageKeyV1}, didapat: ${v1.storageKey}`);
    }

    console.log("  ✅ SUCCESS: Dokumen & Versi 1 berhasil dibuat!");
    console.log(`     - Document ID       : ${doc1.id}`);
    console.log(`     - CurrentVersion ID : ${doc1.currentVersionId}`);
    console.log(`     - Version Number    : ${v1.versionNumber}`);
    console.log(`     - Storage Key       : ${v1.storageKey}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 1]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 2: HAPPY PATH - Buat Versi Kedua Deterministik (v2)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 2] Happy Path: Membuat Versi Kedua (v2) secara deterministik...");
    const hashV2 = crypto.randomBytes(32).toString("hex");
    const storageKeyV2 = `documents/${uniqueSuffix}/v2.pdf`;

    v2 = await versionRepo.create({
      documentId: doc1.id,
      userId: testUserId,
      url: "https://storage.example.com/v2.pdf",
      hash: hashV2,
      storageKey: storageKeyV2,
      fileSize: 153600,
      pageCount: 4,
    });

    if (v2.versionNumber !== 2) {
      throw new Error(`versionNumber harus otomatis terhitung 2, didapat: ${v2.versionNumber}`);
    }
    if (v2.storageKey !== storageKeyV2) {
      throw new Error(`storageKey v2 tidak tersimpan. Didapat: ${v2.storageKey}`);
    }

    console.log("  ✅ SUCCESS: Versi 2 berhasil dibuat dengan versionNumber deterministik!");
    console.log(`     - Version 2 ID      : ${v2.id}`);
    console.log(`     - Version Number    : ${v2.versionNumber}`);
    console.log(`     - Storage Key       : ${v2.storageKey}`);
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 2]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 3: HAPPY PATH - Update Dokumen & Switch Current Version
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 3] Happy Path: Update Dokumen untuk beralih ke Current Version 2...");
    const updated = await docRepo.update(doc1.id, { currentVersionId: v2.id });

    if (updated.currentVersionId !== v2.id) {
      throw new Error("currentVersionId tidak berubah setelah update.");
    }
    if (updated.currentVersion?.versionNumber !== 2) {
      throw new Error("currentVersion relasi tidak memuat versi 2.");
    }

    console.log("  ✅ SUCCESS: Current version berhasil di-switch ke v2 (composite FK valid)!");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 3]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 4: HAPPY PATH - Workflow Dokumen Grup Atomik
  // -------------------------------------------------------------
  let groupDoc = null;
  try {
    console.log("\n▶ [TEST 4] Happy Path: Membuat Dokumen Grup Atomik...");
    const groupHash = crypto.randomBytes(32).toString("hex");
    const groupStorageKey = `groups/${testGroupId}/${uniqueSuffix}/v1.pdf`;

    groupDoc = await workflowRepo.createGroupDocumentAtomic({
      userId: testUserId,
      groupId: testGroupId,
      title: `Group Doc ${uniqueSuffix}`,
      url: "https://storage.example.com/group-v1.pdf",
      hash: groupHash,
      signerUserIds: [testUserId],
      maxFiles: 10,
      storageKey: groupStorageKey,
    });
    createdDocIds.push(groupDoc.id);

    if (!groupDoc.id || groupDoc.groupId !== testGroupId) {
      throw new Error("Dokumen grup gagal dibuat atau groupId tidak cocok.");
    }
    if (groupDoc.currentVersion?.versionNumber !== 1) {
      throw new Error("versionNumber dokumen grup harus 1.");
    }
    if (groupDoc.currentVersion?.storageKey !== groupStorageKey) {
      throw new Error("storageKey dokumen grup tidak cocok.");
    }

    console.log("  ✅ SUCCESS: Dokumen grup atomik berhasil dibuat dengan storageKey & v1!");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 4]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 5: HAPPY PATH - Finalisasi Dokumen Grup Atomik (Signed Version)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 5] Happy Path: Finalisasi Dokumen Grup Atomik (Signed Version)...");
    const signedHash = crypto.randomBytes(32).toString("hex");
    const signedStorageKey = `groups/${testGroupId}/${uniqueSuffix}/signed_v2.pdf`;

    const finalized = await workflowRepo.finalizeGroupOutcomeAtomic({
      documentId: groupDoc.id,
      groupId: testGroupId,
      userId: testUserId,
      publicUrl: "https://storage.example.com/group-signed.pdf",
      signedFileHash: signedHash,
      storageKey: signedStorageKey,
    });

    if (finalized.version.versionNumber !== 2) {
      throw new Error(`Versi hasil finalisasi harus versionNumber: 2, didapat: ${finalized.version.versionNumber}`);
    }
    if (finalized.document.signedStorageKey !== signedStorageKey) {
      throw new Error(`signedStorageKey di model Document tidak cocok. Didapat: ${finalized.document.signedStorageKey}`);
    }

    console.log("  ✅ SUCCESS: Finalisasi dokumen grup berhasil! Signed version v2 dan signedStorageKey tersimpan.");
    passedCount++;
  } catch (err) {
    console.error("  ❌ FAILED [TEST 5]:", err.message);
  }

  // -------------------------------------------------------------
  // TEST 6: NEGATIVE PATH 1 - Duplikasi Hash dalam Dokumen yang Sama Ditolak
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 6] Negative Path: Mencoba upload versi baru dengan hash yang sama pada dokumen yang sama...");
    await versionRepo.create({
      documentId: doc1.id,
      userId: testUserId,
      url: "https://storage.example.com/duplicate-hash.pdf",
      hash: v1.hash, // Hash yang sama dengan v1
    });
    console.error("  ❌ FAILED [TEST 6]: Duplikasi hash dalam satu dokumen diizinkan (seharusnya ditolak)!");
  } catch (err) {
    if (err.message.includes("sudah ada") || err.message.includes("duplikat") || err.code === "P2002" || err.statusCode === 409) {
      console.log(`  ✅ SUCCESS: Duplikasi hash berhasil ditolak: "${err.message}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 6] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // TEST 7: NEGATIVE PATH 2 - Composite FK Integrity (Cross-Document Version Mismatch)
  // -------------------------------------------------------------
  try {
    console.log("\n▶ [TEST 7] Negative Path: Mengaitkan currentVersionId dari Dokumen B ke Dokumen A...");
    // Coba set currentVersionId milik doc1 menjadi versinya groupDoc (id versi milik dokumen lain)
    await basePrisma.document.update({
      where: { id: doc1.id },
      data: { currentVersionId: groupDoc.currentVersionId },
    });
    console.error("  ❌ FAILED [TEST 7]: Composite Foreign Key mengizinkan versi milik dokumen lain ditautkan!");
  } catch (err) {
    if (err.code === "P2003" || err.message.includes("Foreign key") || err.message.includes("constraint")) {
      console.log(`  ✅ SUCCESS: Composite Foreign Key berhasil memblokir cross-document version linking (P2003): "${err.message.split("\n")[0]}"`);
      passedCount++;
    } else {
      console.error("  ❌ FAILED [TEST 7] Unexpected error:", err.message);
    }
  }

  // -------------------------------------------------------------
  // CLEANUP TEST DATA
  // -------------------------------------------------------------
  console.log("\n🧹 Membersihkan data pengujian...");
  try {
    for (const docId of createdDocIds) {
      // Disconnect currentVersionId dulu agar tidak cascade conflict
      await basePrisma.document.update({ where: { id: docId }, data: { currentVersionId: null } }).catch(() => {});
      await basePrisma.groupDocumentSigner.deleteMany({ where: { documentId: docId } }).catch(() => {});
      await basePrisma.documentVersion.deleteMany({ where: { documentId: docId } }).catch(() => {});
      await basePrisma.document.delete({ where: { id: docId } }).catch(() => {});
    }
    if (testGroupId) {
      await basePrisma.groupMember.deleteMany({ where: { groupId: testGroupId } }).catch(() => {});
      await basePrisma.group.delete({ where: { id: testGroupId } }).catch(() => {});
    }
    if (testUserId) {
      await basePrisma.user.delete({ where: { id: testUserId } }).catch(() => {});
    }
    console.log("  ✅ Basis data bersih dari data pengujian Dokumen.");
  } catch (cleanupErr) {
    console.warn("  ⚠️  Pembersihan parsial:", cleanupErr.message);
  }

  console.log("\n=======================================================");
  console.log(`📊 HASIL PENGUJIAN TASK T-07: ${passedCount}/${totalTests} TESTS LOLOS`);
  console.log("=======================================================\n");

  if (passedCount === totalTests) {
    console.log("🎉 SEMUA PENGUJIAN TASK T-07 (DOCUMENT, VERSION & WORKFLOW) LULUS!");
  } else {
    throw new Error(`Ada ${totalTests - passedCount} pengujian yang gagal.`);
  }
}

runDocumentWorkflowTests()
  .catch((err) => {
    console.error("Critical Failure:", err.message);
    process.exit(1);
  })
  .finally(async () => {
    await basePrisma.$disconnect();
    process.exit(0);
  });
