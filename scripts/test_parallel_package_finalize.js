import { v4 } from "uuid";
import { PrismaClient } from "@prisma/client";
import { PrismaPackageRepository } from "../src/repository/prisma/PrismaPackageRepository.js";

const prisma = new PrismaClient();
const repo = new PrismaPackageRepository(prisma);

async function run() {
  console.log("Memulai pengujian paralel finalize package...");
  let userId, packageId, docId, versionId;
  let pkgDocId, pkgSigId;
  
  try {
    // 1. Setup Data
    console.log("1. Setup data pengujian...");
    const user = await prisma.user.create({
      data: {
        id: v4(),
        email: `test-package-${Date.now()}@example.com`,
        name: "Test Package Lock",
        password: "dummy",
        userStatus: "ACTIVE"
      }
    });
    userId = user.id;

    const doc = await prisma.document.create({
      data: {
        id: v4(),
        title: "Dokumen Paket",
        userId: userId,
        status: "draft"
      }
    });
    docId = doc.id;

    const version = await prisma.documentVersion.create({
      data: {
        id: v4(),
        documentId: docId,
        versionNumber: 1,
        url: "http://example.com/dummy.pdf",
        hash: "dummyhash",
        userId: userId
      }
    });
    versionId = version.id;

    await prisma.document.update({
      where: { id: docId },
      data: { currentVersionId: versionId }
    });
    
    const pkg = await prisma.signingPackage.create({
      data: {
        id: v4(),
        title: "Paket Test",
        userId: userId,
        status: "in_progress"
      }
    });
    packageId = pkg.id;

    const pd = await prisma.packageDocument.create({
      data: {
        id: v4(),
        packageId: packageId,
        docVersionId: versionId,
        order: 1
      }
    });
    pkgDocId = pd.id;

    const ps = await prisma.packageSignature.create({
      data: {
        id: v4(),
        packageDocumentId: pkgDocId,
        signerId: userId,
        method: "canvas",
        signatureImageUrl: "http://example.com/sig.png",
        pageNumber: 1,
        positionX: 10,
        positionY: 10,
        width: 100,
        height: 50
      }
    });
    pkgSigId = ps.id;

    console.log(`   Data terbuat. Menjalankan 5 finalisasi paralel...`);

    // 2. Coba parallel finalizePackageItemDb
    const promises = Array(5).fill(0).map((_, i) => repo.finalizePackageItemDb({
      packageId,
      documentId: docId,
      oldVersionId: versionId,
      packageDocumentId: pkgDocId,
      newVersionData: {
        userId,
        url: `http://example.com/new${i}.pdf`,
        hash: `hash${i}`
      },
      signedFileUrl: `http://example.com/new${i}.pdf`
    }));
    
    const results = await Promise.allSettled(promises);
    results.forEach((r, i) => {
        if (r.status === "fulfilled") {
            console.log(`Worker ${i}: Berhasil v${r.value.versionNumber}`);
        } else {
            console.log(`Worker ${i}: Gagal - ${r.reason.message}`);
            if (r.reason.code) {
                console.log(`           Code: ${r.reason.code}`);
            }
        }
    });
    
  } catch (err) {
    console.error("   ❌ GAGAL SET:", err.message);
  } finally {
    // 3. Cleanup
    console.log("\n3. Membersihkan data...");
    if (docId) {
      await prisma.document.update({ where: { id: docId }, data: { currentVersionId: null } }).catch(() => {});
      await prisma.packageSignature.deleteMany({ where: { packageDocumentId: pkgDocId } }).catch(() => {});
      await prisma.packageDocument.delete({ where: { id: pkgDocId } }).catch(() => {});
      await prisma.signingPackage.delete({ where: { id: packageId } }).catch(() => {});
      await prisma.documentVersion.deleteMany({ where: { documentId: docId } }).catch(() => {});
      await prisma.document.delete({ where: { id: docId } }).catch(() => {});
    }
    if (userId) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => {});
    }
    await prisma.$disconnect();
  }
}

run();
