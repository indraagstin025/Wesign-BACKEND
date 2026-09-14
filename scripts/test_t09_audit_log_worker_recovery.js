// scripts/test_t09_audit_log_worker_recovery.js
import 'dotenv/config';
import crypto from 'crypto';
import { getPrisma } from '../src/config/prismaClient.js';
import { applySoftDeleteExtension } from '../src/infrastructure/prisma/softDeleteMiddleware.js';
import PrismaAuditLogRepository from '../src/repository/prisma/PrismaAuditLogRepository.js';
import PrismaSigningJobRepository from '../src/repository/prisma/PrismaSigningJobRepository.js';
import { AUDIT_TARGET_TYPE } from '../src/config/constants.js';

const basePrisma = getPrisma();
const prisma = applySoftDeleteExtension(basePrisma);

const auditRepo = new PrismaAuditLogRepository(prisma);
const jobRepo = new PrismaSigningJobRepository(prisma);

const uniqueSuffix = Date.now();
const TEST_EMAIL = `audit_tester_${uniqueSuffix}@example.com`;
let testUserId = null;
const createdAuditIds = [];
const createdJobIds = [];

async function runAuditAndWorkerTests() {
  console.log("\n========================================================================");
  console.log("🧪 MENJALANKAN TEST TASK T-09: AUDIT LOG SNAPSHOTS & WORKER LEASE LOCK");
  console.log("========================================================================\n");

  let passedCount = 0;
  const totalTests = 9;

  try {
    // 0. Setup Test User
    testUserId = crypto.randomUUID();
    await basePrisma.user.create({
      data: {
        id: testUserId,
        email: TEST_EMAIL,
        name: "Audit Tester",
        password: "DummyPassword123!",
        userStatus: "ACTIVE",
        isVerified: true,
      },
    });

    // ------------------------------------------------------------------
    // TEST 1: Happy Path - AuditLog Snapshot Recording (previousData & newData)
    // ------------------------------------------------------------------
    try {
      console.log("▶️ [TEST 1] Happy Path: Pencatatan Audit Log dengan Snapshot Data (State Before/After)");
      const previousState = { name: "Audit Tester", userStatus: "INACTIVE", address: "Jakarta" };
      const newState = { name: "Audit Tester Updated", userStatus: "ACTIVE", address: "Bandung" };

      const log = await auditRepo.createLog({
        action: "UPDATE_USER",
        actorId: testUserId,
        targetId: testUserId,
        targetType: AUDIT_TARGET_TYPE.USER,
        previousData: previousState,
        newData: newState,
        description: "Pengguna memperbarui status dan profil",
        ipAddress: "192.168.1.10",
        userAgent: "Mozilla/5.0 TestBrowser",
      });

      if (!log || !log.id) {
        throw new Error("Gagal membuat audit log.");
      }
      createdAuditIds.push(log.id);

      if (
        log.action !== "UPDATE_USER" ||
        log.targetType !== AUDIT_TARGET_TYPE.USER ||
        log.previousData?.userStatus !== "INACTIVE" ||
        log.newData?.userStatus !== "ACTIVE" ||
        log.description !== "Pengguna memperbarui status dan profil"
      ) {
        throw new Error(`Data snapshot audit log tidak cocok: ${JSON.stringify(log)}`);
      }

      console.log("   ✅ Audit log berhasil mencatat snapshot previousData & newData serta targetType: USER.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 1 FAILED]:", err.message);
    }

    // ------------------------------------------------------------------
    // TEST 2: Happy Path - AuditLog Query with Filter
    // ------------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 2] Happy Path: Filter Audit Log berdasarkan targetType & targetId");
      const docLog = await auditRepo.createLog({
        action: "DELETE_DOCUMENT",
        actorId: testUserId,
        targetId: "doc-uuid-999",
        targetType: AUDIT_TARGET_TYPE.DOCUMENT,
        previousData: { title: "Surat Kontrak", isDeleted: false },
        newData: { isDeleted: true },
        description: "Dokumen dipindahkan ke trash",
      });
      createdAuditIds.push(docLog.id);

      const queryResult = await auditRepo.findAllLogs(1, 10, {
        targetType: AUDIT_TARGET_TYPE.DOCUMENT,
        targetId: "doc-uuid-999",
      });

      if (queryResult.data.length === 0 || queryResult.data[0].targetId !== "doc-uuid-999") {
        throw new Error("Filter audit log gagal menemukan record dengan targetType DOCUMENT.");
      }

      console.log("   ✅ Filter audit log berhasil: menemukan log dengan targetType DOCUMENT.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 2 FAILED]:", err.message);
    }

    // ------------------------------------------------------------------
    // TEST 3: Happy Path - SigningJob Claim with leaseUntil
    // ------------------------------------------------------------------
    let testJobId = null;
    try {
      console.log("\n▶️ [TEST 3] Happy Path: Worker mengklaim SigningJob dengan batas sewa lock (leaseUntil)");
      const { job } = await jobRepo.createOrReuseJob({
        type: "personal",
        userId: testUserId,
        payloadJson: { test: true, docId: "doc-123" },
      });
      testJobId = job.id;
      createdJobIds.push(testJobId);

      const claimTime = Date.now();
      const claimed = await jobRepo.claimNext({
        workerId: "worker-node-1",
        lockTimeoutMs: 30000,
      });

      if (!claimed || claimed.id !== testJobId) {
        throw new Error("Worker gagal mengklaim queued job.");
      }

      if (
        claimed.status !== "processing" ||
        claimed.lockedBy !== "worker-node-1" ||
        !claimed.lockedAt ||
        !claimed.leaseUntil
      ) {
        throw new Error(`Data claim job tidak lengkap: ${JSON.stringify(claimed)}`);
      }

      const leaseTime = new Date(claimed.leaseUntil).getTime();
      if (leaseTime < claimTime + 20000 || leaseTime > claimTime + 40000) {
        throw new Error(`leaseUntil (${claimed.leaseUntil}) tidak berada dalam rentang ~30s dari waktu klaim.`);
      }

      console.log("   ✅ Worker-node-1 berhasil mengklaim job dengan status processing dan leaseUntil ~30s ke depan.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 3 FAILED]:", err.message);
    }

    // ------------------------------------------------------------------
    // TEST 4: Happy Path - SigningJob Heartbeat Extending leaseUntil
    // ------------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 4] Happy Path: Heartbeat worker memperpanjang batas sewa lock (leaseUntil)");
      const heartbeatTime = Date.now();
      const heartbeatSuccess = await jobRepo.heartbeat({
        jobId: testJobId,
        workerId: "worker-node-1",
        lockTimeoutMs: 60000,
      });

      if (!heartbeatSuccess) {
        throw new Error("Heartbeat mengembalikan false.");
      }

      const updatedJob = await jobRepo.findById(testJobId);
      const newLeaseTime = new Date(updatedJob.leaseUntil).getTime();
      if (newLeaseTime < heartbeatTime + 50000 || newLeaseTime > heartbeatTime + 70000) {
        throw new Error(`Heartbeat gagal memperpanjang leaseUntil ke ~60s: ${updatedJob.leaseUntil}`);
      }

      console.log("   ✅ Heartbeat sukses memperpanjang leaseUntil hingga ~60s ke depan.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 4 FAILED]:", err.message);
    }

    // ------------------------------------------------------------------
    // TEST 5: Happy Path - SigningJob Completion Clears leaseUntil
    // ------------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 5] Happy Path: Penyelesaian job (markCompleted) membersihkan lock & leaseUntil");
      const completedSuccess = await jobRepo.markCompleted({
        jobId: testJobId,
        workerId: "worker-node-1",
        resultJson: { pdfUrl: "https://storage.test/final.pdf" },
      });

      if (!completedSuccess) {
        throw new Error("markCompleted mengembalikan false.");
      }

      const completedJob = await jobRepo.findById(testJobId);
      if (
        completedJob.status !== "completed" ||
        completedJob.progress !== 100 ||
        completedJob.leaseUntil !== null ||
        completedJob.lockedBy !== null
      ) {
        throw new Error(`markCompleted tidak membersihkan lock/leaseUntil dengan benar: ${JSON.stringify(completedJob)}`);
      }

      console.log("   ✅ markCompleted sukses: status completed, progress=100, leaseUntil & lockedBy kembali null.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 5 FAILED]:", err.message);
    }

    // ------------------------------------------------------------------
    // TEST 6: Happy Path - Zombie Job Recovery by Another Worker via Expired leaseUntil
    // ------------------------------------------------------------------
    let zombieJobId = null;
    try {
      console.log("\n▶️ [TEST 6] Happy Path: Worker 2 mengambil alih zombie job yang telah kadaluwarsa lease-nya");
      // Buat job yang 'ditelantarkan' oleh worker mati (leaseUntil 10 detik lalu)
      const expiredTime = new Date(Date.now() - 10000);
      const zombieJob = await basePrisma.signingJob.create({
        data: {
          type: "personal",
          status: "processing",
          userId: testUserId,
          payloadJson: { doc: "zombie_task" },
          lockedBy: "crashed-worker-99",
          lockedAt: new Date(Date.now() - 60000),
          leaseUntil: expiredTime,
          attemptCount: 1,
        },
      });
      zombieJobId = zombieJob.id;
      createdJobIds.push(zombieJobId);

      // Worker 2 klaim job berikutnya
      const recovered = await jobRepo.claimNext({
        workerId: "worker-node-2",
        lockTimeoutMs: 45000,
      });

      if (!recovered || recovered.id !== zombieJobId) {
        throw new Error(`Worker 2 gagal mengambil alih zombie job. Didapat: ${JSON.stringify(recovered)}`);
      }

      if (
        recovered.lockedBy !== "worker-node-2" ||
        recovered.attemptCount !== 2 ||
        new Date(recovered.leaseUntil).getTime() <= Date.now()
      ) {
        throw new Error(`Data recovery zombie job tidak valid: ${JSON.stringify(recovered)}`);
      }

      console.log("   ✅ Worker-node-2 sukses merecovery zombie job dari crashed-worker-99: attemptCount bertambah ke 2 & leaseUntil diperbarui.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 6 FAILED]:", err.message);
    }

    // ------------------------------------------------------------------
    // TEST 7: Negative Path - Active Lease Protects Job from Being Stolen
    // ------------------------------------------------------------------
    let activeJobId = null;
    try {
      console.log("\n▶️ [TEST 7] Negative Path: Job dengan lease AKTIF tidak boleh dicuri worker lain");
      // Job sedang berjalan aktif dengan lease 1 menit ke depan
      const activeJob = await basePrisma.signingJob.create({
        data: {
          type: "personal",
          status: "processing",
          userId: testUserId,
          payloadJson: { doc: "active_task" },
          lockedBy: "healthy-worker-1",
          lockedAt: new Date(),
          leaseUntil: new Date(Date.now() + 60000),
          attemptCount: 1,
        },
      });
      activeJobId = activeJob.id;
      createdJobIds.push(activeJobId);

      // Worker lain mencoba claimNext — tidak boleh dapat job ini karena lease masih berlaku
      const stolen = await jobRepo.claimNext({
        workerId: "intruder-worker",
        lockTimeoutMs: 30000,
      });

      if (stolen && stolen.id === activeJobId) {
        throw new Error("Job yang sedang aktif berhasil dicuri oleh worker lain padahal lease belum habis!");
      }

      console.log("   ✅ Lease aktif berhasil memproteksi job dari pencurian/eksekusi ganda antar worker.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 7 FAILED]:", err.message);
    }

    // ------------------------------------------------------------------
    // TEST 8: Negative Path - nextRetryAt Prevents Premature Re-execution
    // ------------------------------------------------------------------
    let backoffJobId = null;
    try {
      console.log("\n▶️ [TEST 8] Negative Path: Job berstatus queued dengan nextRetryAt masa depan tidak boleh diambil sebelum waktunya");
      // Job sedang menunggu backoff delay (nextRetryAt 2 menit lagi)
      const backoffJob = await basePrisma.signingJob.create({
        data: {
          type: "personal",
          status: "queued",
          userId: testUserId,
          payloadJson: { doc: "backoff_task" },
          nextRetryAt: new Date(Date.now() + 120000),
          attemptCount: 1,
        },
      });
      backoffJobId = backoffJob.id;
      createdJobIds.push(backoffJobId);

      const claimedEarly = await jobRepo.claimNext({
        workerId: "eager-worker",
        lockTimeoutMs: 30000,
      });

      if (claimedEarly && claimedEarly.id === backoffJobId) {
        throw new Error("Job yang dalam masa backoff berhasil diambil sebelum nextRetryAt tiba!");
      }

      console.log("   ✅ nextRetryAt exponential backoff berhasil menahan job dari eksekusi prematur.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 8 FAILED]:", err.message);
    }

    // ------------------------------------------------------------------
    // TEST 9: Negative Path - Invalid Audit Target Type Enum Rejected
    // ------------------------------------------------------------------
    try {
      console.log("\n▶️ [TEST 9] Negative Path: targetType enum ilegal ditolak oleh PostgreSQL");
      let rejected = false;
      try {
        await basePrisma.auditLog.create({
          data: {
            action: "UPDATE_USER",
            actorId: testUserId,
            targetType: "INVALID_TARGET_TYPE",
            description: "Illegal target type",
          },
        });
      } catch (err) {
        rejected = true;
      }

      if (!rejected) {
        throw new Error("PostgreSQL seharusnya menolak targetType yang tidak ada dalam enum AuditTargetType.");
      }

      console.log("   ✅ Integritas enum PostgreSQL teruji: targetType tidak dikenal berhasil ditolak.");
      passedCount++;
    } catch (err) {
      console.error("   ❌ [TEST 9 FAILED]:", err.message);
    }

  } finally {
    // Teardown / Cleanup
    console.log("\n🧹 Membersihkan data testing...");
    try {
      if (createdJobIds.length > 0) {
        await basePrisma.signingJob.deleteMany({
          where: { id: { in: createdJobIds } },
        });
      }
      if (createdAuditIds.length > 0) {
        await basePrisma.auditLog.deleteMany({
          where: { id: { in: createdAuditIds } },
        });
      }
      if (testUserId) {
        await basePrisma.auditLog.deleteMany({
          where: { actorId: testUserId },
        });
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

  console.log("\n========================================================================");
  console.log(`📊 HASIL TEST TASK T-09: ${passedCount}/${totalTests} TESTS BERHASIL`);
  console.log("========================================================================\n");

  if (passedCount === totalTests) {
    console.log("🎉 SEMUA TEST TASK T-09 BERHASIL DILALUI!");
    process.exit(0);
  } else {
    console.error("❌ BEBERAPA TEST GAGAL!");
    process.exit(1);
  }
}

runAuditAndWorkerTests().catch((e) => {
  console.error("Fatal error running test suite:", e);
  process.exit(1);
});
