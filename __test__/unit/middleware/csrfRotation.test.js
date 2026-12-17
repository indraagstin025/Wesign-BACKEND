process.env.NODE_ENV = "test";

import { jest } from "@jest/globals";

jest.mock("../../../src/lib/cache.js", () => ({
  isReady: jest.fn(() => false),
  set: jest.fn(),
  getJSON: jest.fn(),
  invalidate: jest.fn(),
}));

import { generateCsrfToken, csrfValidation } from "../../../src/middleware/csrfMiddleware.js";
import { getRealIpAddress } from "../../../src/utils/requestHelper.js";

describe("CSRF token rotation", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-26T00:00:00.000Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("memakai token yang sama dalam 60 detik lalu merotasi dan menghapus token lama", async () => {
    const first = await generateCsrfToken("user-1");
    const second = await generateCsrfToken("user-1");
    expect(second).toBe(first);

    jest.advanceTimersByTime(61_000);

    const rotated = await generateCsrfToken("user-1");
    expect(rotated).not.toBe(first);

    const oldRequest = {
      method: "POST",
      path: "/api/private",
      headers: { "x-csrf-token": first },
      cookies: {},
    };
    const oldNext = jest.fn();
    await csrfValidation(oldRequest, {}, oldNext);
    expect(oldNext.mock.calls[0][0]).toBeDefined();

    const currentRequest = {
      method: "POST",
      path: "/api/private",
      headers: { "x-csrf-token": rotated },
      cookies: {},
    };
    const currentNext = jest.fn();
    await csrfValidation(currentRequest, {}, currentNext);
    expect(currentNext).toHaveBeenCalledWith();
  });
});

describe("getRealIpAddress", () => {
  it("mengabaikan header IP yang bisa dipalsukan klien", () => {
    const req = {
      ip: "203.0.113.10",
      headers: {
        "cf-connecting-ip": "198.51.100.1",
        "x-real-ip": "198.51.100.2",
        "x-forwarded-for": "198.51.100.3",
      },
    };

    expect(getRealIpAddress(req)).toBe("203.0.113.10");
  });
});
