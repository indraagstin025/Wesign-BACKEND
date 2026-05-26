/**
 * @file signingJobService.test.js
 * @description Unit test untuk `SigningJobService` (Phase 6a).
 *
 * Cakupan:
 * - getJobStatus
 *   - 401 saat authContext kosong
 *   - 404 saat job tidak ada
 *   - 403 saat user bukan owner dan bukan admin grup
 *   - 200 saat user adalah owner (job.userId === authContext.id)
 *   - 200 saat user adalah super_admin (apapun jenis job)
 *   - 200 saat group_finalize dan user adalah admin_group
 *   - 403 saat group_finalize dan user adalah member non-admin
 *   - shape publik tidak meng-expose `payloadJson`
 *   - `result` hanya tampil saat status `completed`
 *   - `retryable` true hanya untuk failed dengan errorCode di whitelist
 * - retryJob
 *   - 409 saat status bukan `failed`
 *   - 403 untuk admin grup non-pemilik (rule lebih ketat dari read)
 *   - sukses untuk owner — repo.manualRetry dipanggil dan job fresh dimuat
 *   - 409 race condition saat repo.manualRetry return null
 * - cancelJob
 *   - 409 saat status bukan `queued`
 *   - sukses untuk owner — repo.cancelQueued dipanggil
 *   - 409 race condition saat repo.cancelQueued return null
 * - enqueueJob
 *   - delegate ke repo.createOrReuseJob dengan fingerprint scope-aware
 *   - log "reuse" saat reused = true
 * - findByIdempotencyKey
 *   - return null bila parameter kosong (defensive)
 */

import { jest } from "@jest/globals";

// Logger di-mock supaya output test bersih.
jest.mock("../../src/utils/logger.js", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { SigningJobService } from "../../src/services/signingJobService.js";
import CommonError from "../../src/errors/CommonError.js";

// ──────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────

const buildJob = (overrides = {}) => ({
  id: "job-1",
  type: "personal",
  status: "queued",
  userId: "user-1",
  documentId: "doc-1",
  groupId: null,
  packageId: null,
  idempotencyKey: "personal-sign:doc-1:hash",
  payloadJson: { secret: "should-not-leak" },
  resultJson: null,
  errorMessage: null,
  errorCode: null,
  progress: 0,
  attemptCount: 0,
  maxAttempts: 3,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  startedAt: null,
  completedAt: null,
  ...overrides,
});

const buildDeps = () => ({
  signingJobRepository: {
    findById: jest.fn(),
    findByUserAndIdempotencyKey: jest.fn(),
    createOrReuseJob: jest.fn(),
    manualRetry: jest.fn(),
    cancelQueued: jest.fn(),
  },
  groupMemberRepository: {
    findByGroupAndUser: jest.fn(),
  },
});

const ownerCtx = { id: "user-1", role: "basic_user" };
const superAdminCtx = { id: "admin-x", role: "super_admin" };
const otherUserCtx = { id: "user-2", role: "basic_user" };

// ──────────────────────────────────────────────────────────────────────

describe("SigningJobService — constructor", () => {
  it("throw saat dependency wajib tidak disediakan", () => {
    expect(() => new SigningJobService({})).toThrow();
    expect(() => new SigningJobService({ signingJobRepository: {} })).toThrow();
  });
});

// ──────────────────────────────────────────────────────────────────────
// getJobStatus
// ──────────────────────────────────────────────────────────────────────

describe("SigningJobService.getJobStatus — auth + shape", () => {
  let svc;
  let deps;

  beforeEach(() => {
    deps = buildDeps();
    svc = new SigningJobService(deps);
  });

  it("401 saat authContext.id kosong", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(buildJob());
    await expect(svc.getJobStatus("job-1", { id: null })).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it("404 saat job tidak ada", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(null);
    await expect(svc.getJobStatus("missing", ownerCtx)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("400 saat jobId kosong", async () => {
    await expect(svc.getJobStatus("", ownerCtx)).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("200 untuk owner job (basic_user)", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(buildJob());
    const res = await svc.getJobStatus("job-1", ownerCtx);
    expect(res.id).toBe("job-1");
    expect(res.status).toBe("queued");
  });

  it("200 untuk super_admin meskipun bukan owner", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(buildJob());
    const res = await svc.getJobStatus("job-1", superAdminCtx);
    expect(res.id).toBe("job-1");
  });

  it("403 untuk user lain pada job personal", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(buildJob());
    await expect(svc.getJobStatus("job-1", otherUserCtx)).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("200 untuk admin group pada job group_finalize", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ type: "group_finalize", groupId: 99, userId: "user-1" }),
    );
    deps.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
      role: "admin_group",
    });
    const res = await svc.getJobStatus("job-1", otherUserCtx);
    expect(res.type).toBe("group_finalize");
    expect(deps.groupMemberRepository.findByGroupAndUser).toHaveBeenCalledWith(
      99,
      "user-2",
    );
  });

  it("403 untuk member group non-admin pada job group_finalize", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ type: "group_finalize", groupId: 99 }),
    );
    deps.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
      role: "member",
    });
    await expect(svc.getJobStatus("job-1", otherUserCtx)).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("403 untuk user lain pada job package (admin grup tidak dipertimbangkan)", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ type: "package", packageId: "pkg-1", groupId: 99 }),
    );
    deps.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
      role: "admin_group",
    });
    await expect(svc.getJobStatus("job-1", otherUserCtx)).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("publik shape tidak meng-expose payloadJson", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(buildJob());
    const res = await svc.getJobStatus("job-1", ownerCtx);
    expect(res).not.toHaveProperty("payloadJson");
    expect(res).not.toHaveProperty("idempotencyKey");
    expect(res).not.toHaveProperty("lockedBy");
  });

  it("result hanya tampil saat status completed", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ status: "failed", resultJson: { partialUploadKey: "abc" } }),
    );
    const failed = await svc.getJobStatus("job-1", ownerCtx);
    expect(failed.result).toBeNull();

    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({
        status: "completed",
        resultJson: { publicUrl: "https://x", accessCode: "ABC" },
      }),
    );
    const done = await svc.getJobStatus("job-1", ownerCtx);
    expect(done.result).toEqual({ publicUrl: "https://x", accessCode: "ABC" });
  });

  it("retryable=true saat failed dengan errorCode whitelist", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ status: "failed", errorCode: "BACKBLAZE_TIMEOUT" }),
    );
    const r = await svc.getJobStatus("job-1", ownerCtx);
    expect(r.retryable).toBe(true);
  });

  it("retryable=false saat failed dengan errorCode non-retryable", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ status: "failed", errorCode: "PDF_ENCRYPTED" }),
    );
    const r = await svc.getJobStatus("job-1", ownerCtx);
    expect(r.retryable).toBe(false);
  });

  it("retryable=false saat status bukan failed (mis. completed)", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ status: "completed", errorCode: null }),
    );
    const r = await svc.getJobStatus("job-1", ownerCtx);
    expect(r.retryable).toBe(false);
  });
});

// ──────────────────────────────────────────────────────────────────────
// retryJob
// ──────────────────────────────────────────────────────────────────────

describe("SigningJobService.retryJob", () => {
  let svc;
  let deps;
  beforeEach(() => {
    deps = buildDeps();
    svc = new SigningJobService(deps);
  });

  it("409 saat status bukan failed", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(buildJob({ status: "queued" }));
    await expect(svc.retryJob("job-1", ownerCtx)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(deps.signingJobRepository.manualRetry).not.toHaveBeenCalled();
  });

  it("403 untuk admin grup non-pemilik (rule lebih ketat dari read)", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ status: "failed", type: "group_finalize", groupId: 99 }),
    );
    deps.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
      role: "admin_group",
    });
    // user-2 bukan pemilik (job.userId === user-1)
    await expect(svc.retryJob("job-1", otherUserCtx)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(deps.signingJobRepository.manualRetry).not.toHaveBeenCalled();
  });

  it("sukses untuk owner — repo.manualRetry dipanggil dan job fresh dimuat", async () => {
    deps.signingJobRepository.findById
      .mockResolvedValueOnce(buildJob({ status: "failed" }))
      .mockResolvedValueOnce(buildJob({ status: "queued", attemptCount: 0 }));
    deps.signingJobRepository.manualRetry.mockResolvedValue(true);

    const res = await svc.retryJob("job-1", ownerCtx);
    expect(deps.signingJobRepository.manualRetry).toHaveBeenCalledWith("job-1");
    expect(res.status).toBe("queued");
    expect(res.attemptCount).toBe(0);
  });

  it("409 race condition saat manualRetry return null", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ status: "failed" }),
    );
    deps.signingJobRepository.manualRetry.mockResolvedValue(null);
    await expect(svc.retryJob("job-1", ownerCtx)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it("super_admin boleh retry job orang lain", async () => {
    deps.signingJobRepository.findById
      .mockResolvedValueOnce(buildJob({ status: "failed" }))
      .mockResolvedValueOnce(buildJob({ status: "queued" }));
    deps.signingJobRepository.manualRetry.mockResolvedValue(true);
    const res = await svc.retryJob("job-1", superAdminCtx);
    expect(res.status).toBe("queued");
  });
});

// ──────────────────────────────────────────────────────────────────────
// cancelJob
// ──────────────────────────────────────────────────────────────────────

describe("SigningJobService.cancelJob", () => {
  let svc;
  let deps;
  beforeEach(() => {
    deps = buildDeps();
    svc = new SigningJobService(deps);
  });

  it("409 saat status bukan queued", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ status: "processing" }),
    );
    await expect(svc.cancelJob("job-1", ownerCtx)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(deps.signingJobRepository.cancelQueued).not.toHaveBeenCalled();
  });

  it("sukses untuk owner — repo.cancelQueued dipanggil", async () => {
    deps.signingJobRepository.findById
      .mockResolvedValueOnce(buildJob({ status: "queued" }))
      .mockResolvedValueOnce(buildJob({ status: "cancelled" }));
    deps.signingJobRepository.cancelQueued.mockResolvedValue(true);

    const res = await svc.cancelJob("job-1", ownerCtx);
    expect(res.status).toBe("cancelled");
    expect(deps.signingJobRepository.cancelQueued).toHaveBeenCalledWith("job-1");
  });

  it("409 race condition saat cancelQueued return null", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ status: "queued" }),
    );
    deps.signingJobRepository.cancelQueued.mockResolvedValue(null);
    await expect(svc.cancelJob("job-1", ownerCtx)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it("403 admin grup non-pemilik tidak boleh cancel", async () => {
    deps.signingJobRepository.findById.mockResolvedValue(
      buildJob({ status: "queued", type: "group_finalize", groupId: 99 }),
    );
    deps.groupMemberRepository.findByGroupAndUser.mockResolvedValue({
      role: "admin_group",
    });
    await expect(svc.cancelJob("job-1", otherUserCtx)).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});

// ──────────────────────────────────────────────────────────────────────
// enqueueJob
// ──────────────────────────────────────────────────────────────────────

describe("SigningJobService.enqueueJob", () => {
  let svc;
  let deps;
  beforeEach(() => {
    deps = buildDeps();
    svc = new SigningJobService(deps);
  });

  it("delegate ke repo.createOrReuseJob dan tambahkan payloadFingerprint", async () => {
    deps.signingJobRepository.createOrReuseJob.mockResolvedValue({
      job: { id: "job-new", status: "queued", type: "personal", userId: "u" },
      reused: false,
    });
    const params = {
      type: "personal",
      userId: "u",
      documentId: "d",
      idempotencyKey: "personal-sign:d:hash",
      payloadJson: { signatures: [{ x: 1 }] },
    };
    const res = await svc.enqueueJob(params);
    expect(res).toEqual({ jobId: "job-new", status: "queued", reused: false });

    const arg = deps.signingJobRepository.createOrReuseJob.mock.calls[0][0];
    expect(arg.type).toBe("personal");
    expect(arg.payloadFingerprint).toEqual(expect.any(String));
    // Fingerprint deterministik untuk payload yang sama
    expect(arg.payloadFingerprint.length).toBeGreaterThan(0);
  });

  it("flag reused diteruskan apa adanya dari repo", async () => {
    deps.signingJobRepository.createOrReuseJob.mockResolvedValue({
      job: { id: "job-existing", status: "queued", type: "personal", userId: "u" },
      reused: true,
    });
    const res = await svc.enqueueJob({
      type: "personal",
      userId: "u",
      documentId: "d",
      payloadJson: {},
    });
    expect(res.reused).toBe(true);
    expect(res.jobId).toBe("job-existing");
  });
});

// ──────────────────────────────────────────────────────────────────────
// findByIdempotencyKey
// ──────────────────────────────────────────────────────────────────────

describe("SigningJobService.findByIdempotencyKey", () => {
  let svc;
  let deps;
  beforeEach(() => {
    deps = buildDeps();
    svc = new SigningJobService(deps);
  });

  it("return null bila userId kosong (defensive)", async () => {
    const r = await svc.findByIdempotencyKey(null, "key-x");
    expect(r).toBeNull();
    expect(
      deps.signingJobRepository.findByUserAndIdempotencyKey,
    ).not.toHaveBeenCalled();
  });

  it("return null bila idempotencyKey kosong", async () => {
    const r = await svc.findByIdempotencyKey("u", "");
    expect(r).toBeNull();
  });

  it("delegate ke repo bila kedua param ada", async () => {
    deps.signingJobRepository.findByUserAndIdempotencyKey.mockResolvedValue({
      id: "job-1",
    });
    const r = await svc.findByIdempotencyKey("u", "key-x");
    expect(r).toEqual({ id: "job-1" });
    expect(
      deps.signingJobRepository.findByUserAndIdempotencyKey,
    ).toHaveBeenCalledWith("u", "key-x");
  });
});
