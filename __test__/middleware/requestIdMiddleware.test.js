import { jest } from "@jest/globals";
import requestIdMiddleware from "../../src/middleware/requestIdMiddleware.js";

const buildRes = () => ({
  locals: {},
  setHeader: jest.fn(),
});

describe("requestIdMiddleware", () => {
  it("memakai X-Request-Id valid dari client", () => {
    const req = { headers: { "x-request-id": "manual-group-test-001" } };
    const res = buildRes();
    const next = jest.fn();

    requestIdMiddleware(req, res, next);

    expect(req.requestId).toBe("manual-group-test-001");
    expect(res.locals.requestId).toBe("manual-group-test-001");
    expect(res.setHeader).toHaveBeenCalledWith("X-Request-Id", "manual-group-test-001");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("membuat request id baru jika header tidak valid", () => {
    const req = { headers: { "x-request-id": "bad id with spaces" } };
    const res = buildRes();
    const next = jest.fn();

    requestIdMiddleware(req, res, next);

    expect(req.requestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(res.locals.requestId).toBe(req.requestId);
    expect(res.setHeader).toHaveBeenCalledWith("X-Request-Id", req.requestId);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
