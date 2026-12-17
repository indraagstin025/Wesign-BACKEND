import { jest } from "@jest/globals";
import { SigningJobUseCases } from "../../../../src/application/signing-jobs/SigningJobUseCases.js";
import { toPublicShape } from "../../../../src/application/signing-jobs/SigningJobHelper.js";

describe("SigningJobUseCases (PA-02)", () => {
  let signingJobRepository;
  let groupMemberRepository;
  let useCases;

  const ownerId = "user-owner";
  const otherUserId = "user-other";
  const jobId = "11111111-1111-4111-8111-111111111111";

  beforeEach(() => {
    signingJobRepository = {
      findById: jest.fn(),
      findByUserAndIdempotencyKey: jest.fn(),
      createOrReuseJob: jest.fn(),
      manualRetry: jest.fn(),
      cancelQueued: jest.fn(),
    };
    groupMemberRepository = {
      findByGroupAndUser: jest.fn(),
    };
    useCases = new SigningJobUseCases({
      signingJobRepository,
      groupMemberRepository,
    });
  });

  describe("getJobStatus (Authorization Matrix)", () => {
    it("mengizinkan pemilik job membaca status dan mensanitasi path errorMessage", async () => {
      signingJobRepository.findById.mockResolvedValue({
        id: jobId,
        type: "personal",
        status: "failed",
        userId: ownerId,
        errorCode: "WORKER_TIMEOUT",
        errorMessage: "ENOENT /var/app/src/workers/secret.js line 10",
        progress: 30,
        attemptCount: 3,
      });

      const status = await useCases.getJobStatus(jobId, { id: ownerId, role: "basic_user" });

      expect(status.retryable).toBe(true);
      expect(status.errorMessage).not.toContain("/var/app");
      expect(status.errorMessage).toContain("[path]");
    });

    it("mengizinkan admin_group membaca job group_finalize di grupnya", async () => {
      signingJobRepository.findById.mockResolvedValue({
        id: jobId,
        type: "group_finalize",
        status: "processing",
        userId: otherUserId,
        groupId: 7,
      });
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "admin_group" });

      const status = await useCases.getJobStatus(jobId, { id: ownerId, role: "basic_user" });
      expect(status.id).toBe(jobId);
    });

    it("menolak member non-admin melihat job group_finalize milik user lain", async () => {
      signingJobRepository.findById.mockResolvedValue({
        id: jobId,
        type: "group_finalize",
        status: "processing",
        userId: otherUserId,
        groupId: 7,
      });
      groupMemberRepository.findByGroupAndUser.mockResolvedValue({ role: "member" });

      await expect(
        useCases.getJobStatus(jobId, { id: ownerId, role: "basic_user" }),
      ).rejects.toThrow("tidak memiliki akses");
    });

    it("menolak akses ke personal job milik user lain", async () => {
      signingJobRepository.findById.mockResolvedValue({
        id: jobId,
        type: "personal",
        status: "completed",
        userId: otherUserId,
      });

      await expect(
        useCases.getJobStatus(jobId, { id: ownerId, role: "basic_user" }),
      ).rejects.toThrow("tidak memiliki akses");
    });
  });

  describe("retryJob & cancelJob", () => {
    it("menolak retry manual jika job gagal dengan error permanen (PA-02)", async () => {
      signingJobRepository.findById.mockResolvedValue({
        id: jobId,
        type: "personal",
        status: "failed",
        userId: ownerId,
        errorCode: "CORRUPTED_PDF",
      });

      await expect(
        useCases.retryJob(jobId, { id: ownerId, role: "basic_user" }),
      ).rejects.toThrow("gagal permanen");
      expect(signingJobRepository.manualRetry).not.toHaveBeenCalled();
    });

    it("mengizinkan retry manual jika job failed dengan kode transient", async () => {
      signingJobRepository.findById
        .mockResolvedValueOnce({
          id: jobId,
          type: "personal",
          status: "failed",
          userId: ownerId,
          errorCode: "BACKBLAZE_TIMEOUT",
        })
        .mockResolvedValueOnce({
          id: jobId,
          type: "personal",
          status: "queued",
          userId: ownerId,
          progress: 0,
        });
      signingJobRepository.manualRetry.mockResolvedValue(true);

      const res = await useCases.retryJob(jobId, { id: ownerId, role: "basic_user" });
      expect(res.status).toBe("queued");
      expect(signingJobRepository.manualRetry).toHaveBeenCalledWith(jobId);
    });

    it("menolak cancel jika job sudah bukan queued", async () => {
      signingJobRepository.findById.mockResolvedValue({
        id: jobId,
        type: "personal",
        status: "processing",
        userId: ownerId,
      });

      await expect(
        useCases.cancelJob(jobId, { id: ownerId, role: "basic_user" }),
      ).rejects.toThrow("Hanya job berstatus 'queued'");
    });

    it("berhasil cancel job queued oleh super_admin", async () => {
      signingJobRepository.findById
        .mockResolvedValueOnce({
          id: jobId,
          type: "personal",
          status: "queued",
          userId: otherUserId,
        })
        .mockResolvedValueOnce({
          id: jobId,
          type: "personal",
          status: "cancelled",
          userId: otherUserId,
        });
      signingJobRepository.cancelQueued.mockResolvedValue(true);

      const res = await useCases.cancelJob(jobId, { id: "admin-1", role: "super_admin" });
      expect(res.status).toBe("cancelled");
    });

    it("toPublicShape menyembunyikan result saat status belum completed", () => {
      const shaped = toPublicShape({
        id: jobId,
        type: "package",
        status: "processing",
        resultJson: { secret: true },
        errorMessage: "C:\\Users\\admin\\app\\key.p12 missing",
      });
      expect(shaped.result).toBeNull();
      expect(shaped.errorMessage).toContain("[path]");
    });
  });
});
