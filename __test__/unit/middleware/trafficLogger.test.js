import { jest } from "@jest/globals";
import { EventEmitter } from "node:events";

const mockCreateMany = jest.fn().mockResolvedValue({ count: 0 });
const mockUserFindMany = jest.fn().mockResolvedValue([]);

jest.mock("../../../src/config/prismaClient.js", () => ({
  getPrisma: jest.fn(() => ({
    user: { findMany: mockUserFindMany },
    apiRequestLog: { createMany: mockCreateMany },
  })),
}));

import { trafficLogger, flushTrafficLoggerOnShutdown } from "../../../src/middleware/trafficLogger.js";
import logger from "../../../src/utils/logger.js";

function emitRequest({ method = "GET", originalUrl = "/api/documents?token=secret123", ip = "203.0.113.5", forwardedFor = "1.2.3.4", userId = null } = {}) {
  const res = new EventEmitter();
  res.statusCode = 200;
  const req = {
    method,
    url: originalUrl,
    originalUrl,
    ip,
    headers: {
      "x-forwarded-for": forwardedFor,
      "user-agent": "JestTestAgent/1.0",
    },
    socket: { remoteAddress: "10.0.0.1" },
    user: userId ? { id: userId } : null,
  };
  const next = jest.fn();
  trafficLogger(req, res, next);
  expect(next).toHaveBeenCalledTimes(1);
  res.emit("finish");
}

describe("trafficLogger hardening (PERF-07)", () => {
  beforeEach(async () => {
    await flushTrafficLoggerOnShutdown();
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await flushTrafficLoggerOnShutdown();
  });

  it("memangkas query string sensitif dan menggunakan req.ip (bukan raw x-forwarded-for)", async () => {
    emitRequest({
      originalUrl: "/api/verify/unlock?pin=999999&token=abc",
      ip: "198.51.100.20",
      forwardedFor: "9.9.9.9",
    });

    await flushTrafficLoggerOnShutdown();

    expect(mockCreateMany).toHaveBeenCalledTimes(1);
    const inserted = mockCreateMany.mock.calls[0][0].data;
    expect(inserted).toHaveLength(1);
    expect(inserted[0].endpoint).toBe("/api/verify/unlock");
    expect(inserted[0].ipAddress).toBe("198.51.100.20");
  });

  it("membatasi buffer maksimal 1000 entri untuk mencegah OOM saat DB lambat", async () => {
    // Tahan DB flush sementara agar entri menumpuk di test buffer
    let releaseFirstFlush;
    mockCreateMany.mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseFirstFlush = () => resolve({ count: 100 });
      }),
    );

    const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      // Kirim 1200 request: 100 pertama langsung di-splice oleh flush pertama,
      // sisanya maksimal 1000 masuk buffer, 100 berikutnya di-drop oleh cap!
      for (let i = 0; i < 1200; i++) {
        emitRequest({ originalUrl: `/api/ping/${i}` });
      }

      releaseFirstFlush?.();
      await flushTrafficLoggerOnShutdown();

      const totalWritten = mockCreateMany.mock.calls.reduce(
        (acc, call) => acc + (call[0]?.data?.length || 0),
        0,
      );
      expect(totalWritten).toBeLessThanOrEqual(1100);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
