import { jest } from "@jest/globals";
import request from "supertest";

const mockInitCache = jest.fn();
const mockIsReady = jest.fn(() => false);

jest.mock("../../../src/lib/cache.js", () => ({
  initCache: mockInitCache,
  closeCache: jest.fn(),
  isReady: mockIsReady,
  cacheAside: jest.fn((_key, fn) => fn()),
  invalidate: jest.fn(),
  invalidatePattern: jest.fn(),
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue(false),
  getClient: jest.fn(() => null),
}));

jest.mock("../../../src/infrastructure/prisma/softDeleteMiddleware.js", () => ({
  applySoftDeleteExtension: jest.fn((prisma) => prisma),
}));

jest.mock("../../../src/config/prismaClient.js", () => ({
  getPrisma: jest.fn(() => ({
    user: { findMany: jest.fn().mockResolvedValue([]) },
    apiRequestLog: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
  })),
  setPrisma: jest.fn(),
}));

let createApp;
let flushTrafficLoggerOnShutdown;

beforeAll(() => {
  process.env.NODE_ENV = "test";
  process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-access-secret-at-least-32-characters";
  process.env.REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET || "test-refresh-secret-at-least-32-characters";
  process.env.B2_ENDPOINT = process.env.B2_ENDPOINT || "https://s3.us-west-004.backblazeb2.com";
  process.env.B2_REGION = process.env.B2_REGION || "us-west-004";
  process.env.B2_BUCKET_NAME = process.env.B2_BUCKET_NAME || "test-bucket";
  process.env.B2_KEY_ID = process.env.B2_KEY_ID || "test-key";
  process.env.B2_APPLICATION_KEY = process.env.B2_APPLICATION_KEY || "test-app-key";
  process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-service-role-key";
  process.env.SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || "avatars";

  ({ createApp } = require("../../../src/app.js"));
  ({ flushTrafficLoggerOnShutdown } = require("../../../src/middleware/trafficLogger.js"));
});

afterAll(async () => {
  if (flushTrafficLoggerOnShutdown) {
    await flushTrafficLoggerOnShutdown();
  }
});

describe("app.js factory & health endpoints (PERF-01, PERF-09)", () => {
  it("tidak memanggil initCache saat module app.js diload atau createApp dipanggil", () => {
    const mockPrisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ "?column?": 1 }]),
    };

    createApp({ prisma: mockPrisma });
    expect(mockInitCache).not.toHaveBeenCalled();
  });

  it("GET /api/health mengembalikan 200 tanpa menyentuh database", async () => {
    const mockPrisma = {
      $queryRaw: jest.fn(),
    };
    const { app } = createApp({ prisma: mockPrisma });

    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("GET /api/health/ready mengembalikan 200 saat DB up dan lapor status cache", async () => {
    mockIsReady.mockReturnValueOnce(true);
    const mockPrisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ "?column?": 1 }]),
    };
    const { app } = createApp({ prisma: mockPrisma });

    const res = await request(app).get("/api/health/ready");

    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({
        status: "ready",
        db: "up",
        cache: "up",
      }),
    );
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("GET /api/health/ready mengembalikan 503 saat query database gagal", async () => {
    const mockPrisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error("ECONNREFUSED 127.0.0.1:5432")),
    };
    const { app } = createApp({ prisma: mockPrisma });

    const res = await request(app).get("/api/health/ready");

    expect(res.status).toBe(503);
    expect(res.body).toEqual(
      expect.objectContaining({
        status: "not_ready",
        db: "down",
      }),
    );
    // Pastikan error internal DB tidak bocor ke respons publik
    expect(JSON.stringify(res.body)).not.toContain("ECONNREFUSED");
  });
});
