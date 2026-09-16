import { v4 } from "uuid";
import { PrismaClient } from "@prisma/client";
import { PrismaDocumentRepository } from "../src/repository/prisma/PrismaDocumentRepository.js";

const prisma = new PrismaClient();
const repo = new PrismaDocumentRepository(prisma);

async function run() {
  console.log("Memulai pengujian hard delete dokumen...");
  let userId, docId, versionId;
  
  try {
    // 1. Setup Data
    console.log("1. Setup data pengujian...");
    const user = await prisma.user.create({
      data: {
        id: v4(),
        email: `test-harddelete-${Date.now()}@example.com`,
        name: "Test Hard Delete",
        password: "dummy",
        userStatus: "ACTIVE"
      }
    });
    userId = user.id;

    const doc = await prisma.document.create({
      data: {
        id: v4(),
        title: "Dokumen Hard Delete Test",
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

    // Tautkan currentVersionId (ini yang memicu RESTRICT)
    await prisma.document.update({
      where: { id: docId },
      data: { currentVersionId: versionId }
    });
    
    console.log(`   Dokumen terbuat: ${docId}, CurrentVersion: ${versionId}`);

    // 2. Coba forceDeleteDocument
    console.log("\n2. Menguji repo.hardDelete...");
    await repo.hardDelete(docId);
    console.log("   ✅ BERHASIL: forceDeleteDocument dapat menghapus dokumen dengan currentVersionId!");

  } catch (err) {
    console.error("   ❌ GAGAL:", err.message);
    if (err.code === "P2003") {
      console.error("      Terkena constraint P2003 (RESTRICT) pada currentVersionId!");
    }
  } finally {
    // 3. Cleanup
    console.log("\n3. Membersihkan data...");
    if (docId) {
      await prisma.document.update({ where: { id: docId }, data: { currentVersionId: null } }).catch(() => {});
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
