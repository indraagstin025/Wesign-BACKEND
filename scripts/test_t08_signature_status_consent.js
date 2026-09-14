// scripts/test_t08_signature_status_consent.js
import 'dotenv/config';
import crypto from 'crypto';
import { getPrisma } from '../src/config/prismaClient.js';
import { applySoftDeleteExtension } from '../src/infrastructure/prisma/softDeleteMiddleware.js';
import PrismaSignatureRepository from '../src/repository/prisma/PrismaSignatureRepository.js';
import PrismaGroupSignatureRepository from '../src/repository/prisma/PrismaGroupSignatureRepository.js';
import PrismaPackageRepository from '../src/repository/prisma/PrismaPackageRepository.js';
import { normalizeSignatureStatus, SIGNATURE_STATUS } from '../src/config/constants.js';

const basePrisma = getPrisma();
const prisma = applySoftDeleteExtension(basePrisma);

const personalSigRepo = new PrismaSignatureRepository(prisma);
const groupSigRepo = new PrismaGroupSignatureRepository(prisma);
const packageRepo = new PrismaPackageRepository(prisma);

const uniqueSuffix = Date.now();
const TEST_EMAIL = `sig_tester_${uniqueSuffix}@example.com`;
let testUserId = null;
let testGroupId = null;
let testDocId = null;
let testDocVersionId = null;
let testPackageId = null;
let testPackageDocId = null;

async function runSignatureTests() {
  console.log("\n=================================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-08: SIGNATURE STATUS & PP 71/2019 CONSENT");
  console.log("=================================================================\n");

  let passedCount = 0;
  const totalTests = 9;

  try {
    // 0. Setup Test Data (User, Group, Document, DocumentVersion, Package)
    testUserId = crypto.randomUUID();
    await basePrisma.user.create({
      data: {
        id: testUserId,
        email: TEST_EMAIL,
        name: "Signature Tester",
        password: "DummyPassword123!",
        userStatus: "ACTIVE",
        isVerified: true,
      },
    });

    const group = await basePrisma.group.create({
      data: {
        name: `Sig Test Group ${uniqueSuffix}`,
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

    testDocId = crypto.randomUUID();
    testDocVersionId = crypto.randomUUID();
    await basePrisma.document.create({
      data: {
        id: testDocId,
        title: "Test Group Document for Signing",
        userId: testUserId,
        groupId: testGroupId,
        type: "Group",
        status: "pending",
        versions: {
          create: {
            id: testDocVersionId,
            versionNumber: 1,
            url: "https://storage.test/group_doc.pdf",
            hash: `hash_${uniqueSuffix}`,
            fileSize: 1024,
            userId: testUserId,
          },
        },
        signerRequests: {
          create: {
            userId: testUserId,
            status: "PENDING",
            order: 1,
          },
        },
      },
    });

    await basePrisma.document.update({
      where: { id: testDocId },
      data: { currentVersionId: testDocVersionId },
    });

    // Setup Package
    const pkg = await packageRepo.createPackageWithDocuments(
      testUserId,
      `Signing Package ${uniqueSuffix}`,
      "General",
      [testDocVersionId]
    );
    testPackageId = pkg.id;
    const pkgDoc = await basePrisma.packageDocument.findFirst({
      where: { packageId: testPackageId },
    });
    testPackageDocId = pkgDoc.id;

    // -------------------------------------------------------------
    // TEST 1: Happy Path - normalizeSignatureStatus Helper
    // -------------------------------------------------------------
    try {
      console.log("▶️ [TEST 1] Happy Path: normalizeSignatureStatus enum mapping");
      if (
        normalizeSignatureStatus("draft") !== SIGNATURE_STATUS.DRAFT ||
        normalizeSignatureStatus("DRAFT") !== SIGNATURE_STATUS.DRAFT ||
        normalizeSignatureStatus("final") !== SIGNATURE_STATUS.SIGNED ||
        normalizeSignatureStatus("SIGNED") !== SIGNATURE_STATUS.SIGNED ||
        normalizeSignatureStatus("PENDING") !== SIGNATURE_STATUS.PENDING ||
        normalizeSignatureStatus("REJECTED") !== SIGNATURE_STATUS.REJECTED ||
        normalizeSignatureStatus("unknown_status") !== SIGNATURE_STATUS.DRAFT
      ) {
        throw new Error("Mapping status signature tidak sesuai dengan spesifikasi enum PostgreSQL.");
      }

      console.log("   ✅ Status mapping diverifikasi: draft->DRAFT, final->SIGNED, unknown->DRAFT");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 1 FAILED]:", err.message);
    }

    // -------------------------------------------------------------
    // TEST 2: Happy Path - Personal Signature Draft -> Signed with PP 71/2019
    // -------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 2] Happy Path: Personal Signature Draft -> Signed (signedAt nullability & Consent)");
      const draft = await personalSigRepo.create({
        documentVersionId: testDocVersionId,
        userId: testUserId,
        status: "DRAFT",
        pageNumber: 1,
        positionX: 100,
        positionY: 200,
        width: 150,
        height: 60,
        signatureImageUrl: "https://storage.test/draft_sig.png",
      });

      if (draft.status !== "DRAFT" || draft.signedAt !== null) {
        throw new Error(`Draft personal signature harus berstatus DRAFT dan signedAt null. Ditemukan: status=${draft.status}, signedAt=${draft.signedAt}`);
      }

      // Update to SIGNED with consent and storageKey
      const consentDate = new Date();
      const signed = await personalSigRepo.update(draft.id, {
        status: "SIGNED",
        storageKey: "signatures/personal_secure_01.png",
        consentText: "Saya menyetujui penandatanganan dokumen elektronik ini secara sadar.",
        consentTimestamp: consentDate,
        signerPublicKey: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A...",
        accessCode: "ACC-PERSONAL-1",
      });

      if (
        signed.status !== "SIGNED" ||
        !signed.signedAt ||
        signed.storageKey !== "signatures/personal_secure_01.png" ||
        signed.consentText !== "Saya menyetujui penandatanganan dokumen elektronik ini secara sadar." ||
        !signed.signerPublicKey
      ) {
        throw new Error("Field PP 71/2019 (consent, storageKey, signerPublicKey, signedAt) tidak tersimpan dengan benar.");
      }

      console.log("   ✅ Personal signature draft (signedAt null) berhasil ditransisikan ke SIGNED dengan bukti persetujuan aktif (PP 71/2019).");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 2 FAILED]:", err.message);
    }

    // -------------------------------------------------------------
    // TEST 3: Happy Path - Personal Signature Batch createMany
    // -------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 3] Happy Path: Personal Signature Batch createMany dengan status mapping");
      const batchResult = await personalSigRepo.createMany([
        {
          documentVersionId: testDocVersionId,
          userId: testUserId,
          status: "final", // legacy 'final' should map to 'SIGNED'
          pageNumber: 1,
          positionX: 50,
          positionY: 50,
          width: 100,
          height: 40,
          signatureImageUrl: "https://storage.test/batch_1.png",
          storageKey: "signatures/batch_1.png",
        },
        {
          documentVersionId: testDocVersionId,
          userId: testUserId,
          status: "SIGNED",
          pageNumber: 2,
          positionX: 60,
          positionY: 60,
          width: 100,
          height: 40,
          signatureImageUrl: "https://storage.test/batch_2.png",
          storageKey: "signatures/batch_2.png",
        },
      ]);

      if (batchResult.length !== 2) {
        throw new Error(`Expected 2 signatures created, got ${batchResult.length}`);
      }

      for (const sig of batchResult) {
        if (sig.status !== "SIGNED" || !sig.signedAt || !sig.storageKey) {
          throw new Error(`Batch signature tidak memiliki status SIGNED, signedAt, atau storageKey. sig=${JSON.stringify(sig)}`);
        }
      }

      console.log("   ✅ Batch createMany berhasil membuat signatures dengan status SIGNED, signedAt terisi, dan storageKey.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 3 FAILED]:", err.message);
    }

    // -------------------------------------------------------------
    // TEST 4: Happy Path - Group Signature Draft & Atomic Conditional Update
    // -------------------------------------------------------------
    let groupSigDraftId = null;
    try {
      console.log("\n▶️ [TEST 4] Happy Path: Group Signature Draft & updateConditional drag/resize");
      const draftGroup = await groupSigRepo.create({
        documentVersionId: testDocVersionId,
        userId: testUserId,
        status: "draft", // legacy 'draft' should map to 'DRAFT'
        pageNumber: 1,
        positionX: 120,
        positionY: 220,
        width: 160,
        height: 70,
        signatureImageUrl: "https://storage.test/group_draft.png",
      });
      groupSigDraftId = draftGroup.id;

      if (draftGroup.status !== "DRAFT" || draftGroup.signedAt !== null) {
        throw new Error(`Group signature draft harus status DRAFT dan signedAt null. Ditemukan: ${draftGroup.status}, ${draftGroup.signedAt}`);
      }

      // Drag & drop update conditional
      const updateCond = await groupSigRepo.updateConditional({
        id: groupSigDraftId,
        signerId: testUserId,
        requireStatus: "DRAFT",
        data: {
          positionX: 300,
          positionY: 400,
        },
      });

      if (updateCond.count !== 1) {
        throw new Error(`updateConditional harus mengembalikan count: 1, didapat: ${updateCond.count}`);
      }

      const updatedSig = await groupSigRepo.findById(groupSigDraftId);
      if (updatedSig.positionX !== 300 || updatedSig.positionY !== 400) {
        throw new Error("Posisi signature draft tidak terupdate dengan benar.");
      }

      console.log("   ✅ Group signature draft berhasil dibuat dan updateConditional (drag & drop) sukses.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 4 FAILED]:", err.message);
    }

    // -------------------------------------------------------------
    // TEST 5: Happy Path - Group Signature Transaction Signing (signWithTransaction)
    // -------------------------------------------------------------
    let executedSigId = null;
    try {
      console.log("\n▶️ [TEST 5] Happy Path: Group Signature Transaction Signing (signWithTransaction)");
      const signResult = await groupSigRepo.signWithTransaction({
        documentId: testDocId,
        userId: testUserId,
        existingSignatureId: groupSigDraftId,
        payload: {
          documentVersionId: testDocVersionId,
          pageNumber: 1,
          positionX: 300,
          positionY: 400,
          width: 160,
          height: 70,
          signatureImageUrl: "https://storage.test/group_signed.png",
          storageKey: "signatures/group_signed_secure.png",
          consentText: "Saya menyetujui seluruh klausul dalam dokumen grup ini.",
          consentTimestamp: new Date(),
          signerPublicKey: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A_GROUP...",
          accessCode: "GRP-ACC-101",
        },
      });

      executedSigId = signResult.finalSignature.id;
      if (
        signResult.finalSignature.status !== "SIGNED" ||
        !signResult.finalSignature.signedAt ||
        signResult.finalSignature.storageKey !== "signatures/group_signed_secure.png" ||
        signResult.pendingCount !== 0
      ) {
        throw new Error(`signWithTransaction gagal menghasilkan data valid: status=${signResult.finalSignature.status}, pendingCount=${signResult.pendingCount}`);
      }

      // Verify GroupDocumentSigner status
      const signerRow = await basePrisma.groupDocumentSigner.findFirst({
        where: { documentId: testDocId, userId: testUserId },
      });
      if (signerRow.status !== "SIGNED" || signerRow.signatureGroupId !== executedSigId) {
        throw new Error(`GroupDocumentSigner harus berstatus SIGNED dan menunjuk signatureGroupId. Ditemukan: ${signerRow.status}`);
      }

      console.log("   ✅ signWithTransaction sukses: status SIGNED, signedAt terisi, GroupDocumentSigner terupdate ke SIGNED, pendingCount=0.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 5 FAILED]:", err.message);
    }

    // -------------------------------------------------------------
    // TEST 6: Happy Path - Package Signature Creation with Consent & StorageKey
    // -------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 6] Happy Path: Package Signature creation dengan PP 71/2019 consent");
      const pkgSigs = await packageRepo.createPackageSignatures([
        {
          packageDocumentId: testPackageDocId,
          signerId: testUserId,
          signatureImageUrl: "https://storage.test/pkg_sig.png",
          storageKey: "signatures/pkg_sig_01.png",
          consentText: "Persetujuan paket dokumen elektronik disetujui.",
          consentTimestamp: new Date().toISOString(),
          signerPublicKey: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A_PKG...",
          pageNumber: 1,
          positionX: 50,
          positionY: 50,
          width: 120,
          height: 50,
          method: "canvas",
          status: "SIGNED",
        },
      ]);

      if (pkgSigs.length !== 1) {
        throw new Error(`Expected 1 package signature, got ${pkgSigs.length}`);
      }

      const pkgSigId = pkgSigs[0].id;
      const fetchedPkgSig = await packageRepo.findPackageSignatureById(pkgSigId);
      if (
        fetchedPkgSig.status !== "SIGNED" ||
        !fetchedPkgSig.signedAt ||
        fetchedPkgSig.storageKey !== "signatures/pkg_sig_01.png" ||
        fetchedPkgSig.consentText !== "Persetujuan paket dokumen elektronik disetujui."
      ) {
        throw new Error(`Package signature data PP 71/2019 tidak lengkap: ${JSON.stringify(fetchedPkgSig)}`);
      }

      console.log("   ✅ PackageSignature berhasil dibuat dengan status SIGNED, signedAt terisi, dan consent fields tercatat.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 6 FAILED]:", err.message);
    }

    // -------------------------------------------------------------
    // TEST 7: Happy Path - findFinalAccessCodeByDocumentId
    // -------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 7] Happy Path: findFinalAccessCodeByDocumentId mencari signature status SIGNED");
      const accessCode = await groupSigRepo.findFinalAccessCodeByDocumentId(testDocId);
      if (accessCode !== "GRP-ACC-101") {
        throw new Error(`Expected accessCode 'GRP-ACC-101', got '${accessCode}'`);
      }

      console.log("   ✅ findFinalAccessCodeByDocumentId berhasil mengambil access code dari signature berstatus SIGNED.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 7 FAILED]:", err.message);
    }

    // -------------------------------------------------------------
    // TEST 8: Negative Path - updateConditional Guard Failure on SIGNED
    // -------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 8] Negative Path: updateConditional gagal jika signature sudah SIGNED");
      // executedSigId is now SIGNED, requesting update with requireStatus: 'DRAFT' must fail
      const result = await groupSigRepo.updateConditional({
        id: executedSigId,
        signerId: testUserId,
        requireStatus: "DRAFT",
        data: {
          positionX: 999,
        },
      });

      if (result.count !== 0) {
        throw new Error(`updateConditional harus gagal (count: 0) saat requireStatus 'DRAFT' tidak cocok dengan row 'SIGNED'.`);
      }

      console.log("   ✅ updateConditional guard berhasil: count=0 saat mencoba menggeser signature yang sudah SIGNED.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 8 FAILED]:", err.message);
    }

    // -------------------------------------------------------------
    // TEST 9: Negative Path - Re-signing Rejected when Signer is already SIGNED
    // -------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 9] Negative Path: signWithTransaction melempar BadRequest bila user sudah menandatangani");
      let threwError = false;
      try {
        await groupSigRepo.signWithTransaction({
          documentId: testDocId,
          userId: testUserId,
          existingSignatureId: executedSigId,
          payload: {
            documentVersionId: testDocVersionId,
            pageNumber: 1,
            positionX: 300,
            positionY: 400,
            width: 160,
            height: 70,
            signatureImageUrl: "https://storage.test/duplicate.png",
          },
        });
      } catch (err) {
        threwError = true;
        if (!err.message.includes("Anda sudah menandatangani")) {
          throw new Error(`Pesan error tidak sesuai: ${err.message}`);
        }
      }

      if (!threwError) {
        throw new Error("signWithTransaction harus gagal bila signer sudah berstatus SIGNED.");
      }

      console.log("   ✅ Re-signing dicegah secara atomic: melempar error 'Anda sudah menandatangani atau bukan signer aktif...'.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 9 FAILED]:", err.message);
    }

  } finally {
    // Teardown / Cleanup test data
    console.log("\n🧹 Membersihkan data testing...");
    try {
      if (testPackageId) {
        await basePrisma.packageSignature.deleteMany({
          where: { packageDocument: { packageId: testPackageId } },
        });
        await basePrisma.packageDocument.deleteMany({
          where: { packageId: testPackageId },
        });
        await basePrisma.signingPackage.deleteMany({
          where: { id: testPackageId },
        });
      }
      if (testDocId) {
        await basePrisma.document.updateMany({
          where: { id: testDocId },
          data: { currentVersionId: null },
        });
        await basePrisma.signaturePersonal.deleteMany({
          where: { documentVersion: { documentId: testDocId } },
        });
        await basePrisma.signatureGroup.deleteMany({
          where: { documentVersion: { documentId: testDocId } },
        });
        await basePrisma.groupDocumentSigner.deleteMany({
          where: { documentId: testDocId },
        });
        await basePrisma.documentVersion.deleteMany({
          where: { documentId: testDocId },
        });
        await basePrisma.document.deleteMany({
          where: { id: testDocId },
        });
      }
      if (testGroupId) {
        await basePrisma.groupMember.deleteMany({
          where: { groupId: testGroupId },
        });
        await basePrisma.group.deleteMany({
          where: { id: testGroupId },
        });
      }
      if (testUserId) {
        await basePrisma.user.deleteMany({
          where: { id: testUserId },
        });
      }
      console.log("   Data testing berhasil dibersihkan.");
    } catch (cleanupErr) {
      console.warn("   Peringatan cleanup:", cleanupErr.message);
    }

    await basePrisma.$disconnect();
  }

  console.log("\n=================================================================");
  console.log(`📊 HASIL TEST TASK T-08: ${passedCount}/${totalTests} TESTS BERHASIL`);
  console.log("=================================================================\n");

  if (passedCount === totalTests) {
    console.log("🎉 SEMUA TEST TASK T-08 BERHASIL DILALUI!");
    process.exit(0);
  } else {
    console.error("❌ BEBERAPA TEST GAGAL!");
    process.exit(1);
  }
}

runSignatureTests().catch((e) => {
  console.error("Fatal error running test suite:", e);
  process.exit(1);
});
