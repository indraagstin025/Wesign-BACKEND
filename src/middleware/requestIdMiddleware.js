import crypto from "node:crypto";

const REQUEST_ID_HEADER = "x-request-id";
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

const normalizeRequestId = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!SAFE_REQUEST_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
};

const requestIdMiddleware = (req, res, next) => {
  const requestId = normalizeRequestId(req.headers[REQUEST_ID_HEADER]) || crypto.randomUUID();

  req.requestId = requestId;
  res.locals.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  next();
};

export default requestIdMiddleware;
