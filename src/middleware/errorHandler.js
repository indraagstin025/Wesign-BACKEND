import BaseError from "../errors/BaseError.js";
import multer from "multer";
import { Prisma } from "@prisma/client";
import { DOCUMENT_LIMITS } from "../config/constants.js";

/**
 * [BE-26] Structured JSON logging untuk error.
 *
 * Sebelumnya:
 * - Non-production: 3 separate `console.log/error` calls dengan dekorator string
 *   ("--- ERROR LOG ---") yang menyulitkan parsing log.
 * - Production: hanya `err.message` — kehilangan context request, stack, code.
 *
 * Sekarang single line JSON yang bisa di-parse log aggregator (Datadog,
 * Loggly, ELK). Dev tetap dapat stack trace; production stack disembunyikan
 * untuk hindari leak info.
 *
 * Log level dipilih berdasarkan severity:
 * - Expected auth errors (SESSION_EXPIRED, INVALID_CREDENTIALS, MISSING_TOKEN,
 *   INVALID_TOKEN) → suppressed total. Ini terjadi natural saat user aktif
 *   (token expired tiap ~15 menit, login fail tiap salah password). Tidak
 *   ada nilai diagnostik untuk di-log; bikin signal-to-noise jelek di
 *   production log.
 * - Lain client errors 4xx (validation, not found, forbidden) → `warn`, tanpa
 *   stack. Tetap di-log karena indikasi user behavior anomalous.
 * - Server errors 5xx (DB down, internal exception) → `error` dengan stack.
 *
 * @private
 */
const SUPPRESSED_ERROR_CODES = new Set([
  "SESSION_EXPIRED",
  "INVALID_CREDENTIALS",
  "MISSING_TOKEN",
  "INVALID_TOKEN",
]);

const _logError = (err, req) => {
  const isProduction = process.env.NODE_ENV === "production";

  // Suppress expected auth errors total — tidak ada nilai diagnostik.
  if (err.code && SUPPRESSED_ERROR_CODES.has(err.code)) {
    return;
  }

  // Tentukan severity berdasarkan statusCode (BaseError punya field statusCode,
  // selain itu treat sebagai 5xx).
  const statusCode = err.statusCode || 500;
  const isClientError = statusCode >= 400 && statusCode < 500;

  // Client error 4xx (selain yang di-suppress) — log sebagai warn tanpa stack.
  // Stack trace di sini noise; backtrace SDK ke router/middleware bukan info
  // yang actionable. Code + message + path sudah cukup untuk diagnostik.
  const level = isClientError ? "warn" : "error";

  const payload = {
    timestamp: new Date().toISOString(),
    level,
    requestId: req.requestId,
    method: req.method,
    path: req.originalUrl,
    userId: req.user?.id,
    fingerprint: req.fingerprint,
    error: {
      name: err.name,
      message: err.message,
      code: err.code,
      // Stack: hanya untuk 5xx dan non-production. 4xx tidak butuh stack
      // karena origin selalu di middleware/controller validation, bukan
      // bug runtime yang perlu di-trace.
      stack: !isClientError && !isProduction ? err.stack : undefined,
    },
  };

  // Pakai console.warn untuk 4xx supaya log aggregator bisa filter.
  // (Datadog/Loggly map "warn" ke severity rendah, "error" ke alerting tier.)
  if (level === "warn") {
    console.warn(JSON.stringify(payload));
  } else {
    console.error(JSON.stringify(payload));
  }
};

const withRequestId = (res, payload) => {
  const requestId = res.locals?.requestId;
  return requestId ? { ...payload, requestId } : payload;
};

const sendJsonSyntaxError = (err, res) => {
  if (!(err instanceof SyntaxError && err.status === 400 && "body" in err)) return null;
  return res.status(400).json(withRequestId(res, {
    status: "fail",
    code: "INVALID_JSON_FORMAT",
    message: "Format JSON yang dikirim tidak valid. Cek kembali tanda kurung atau koma.",
  }));
};

const sendPrismaKnownRequestError = (err, res) => {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return null;

  if (err.code === "P2002") {
    const field = err.meta?.target ? err.meta.target.join(", ") : "Field";
    return res.status(409).json(withRequestId(res, {
      status: "fail",
      code: "DATA_CONFLICT",
      message: `Data pada ${field} sudah terdaftar. Gunakan data lain.`,
    }));
  }

  if (err.code === "P2025") {
    return res.status(404).json(withRequestId(res, {
      status: "fail",
      code: "RESOURCE_NOT_FOUND",
      message: "Data yang ingin diakses atau diubah tidak ditemukan.",
    }));
  }

  return res.status(400).json(withRequestId(res, {
    status: "fail",
    code: "DATABASE_REQUEST_ERROR",
    message: "Terjadi kesalahan dalam permintaan data ke database.",
  }));
};

const sendPrismaValidationError = (err, res) => {
  if (!(err instanceof Prisma.PrismaClientValidationError)) return null;
  return res.status(400).json(withRequestId(res, {
    status: "fail",
    code: "INVALID_DATA_FORMAT",
    message: "Format data atau filter yang dikirimkan tidak sesuai dengan kriteria sistem.",
  }));
};

const sendPrismaInitializationError = (err, res) => {
  if (!(err instanceof Prisma.PrismaClientInitializationError)) return null;
  return res.status(503).json(withRequestId(res, {
    status: "error",
    code: "DATABASE_CONNECTION_ERROR",
    message: "Gagal menghubungkan ke layanan database. Silakan coba beberapa saat lagi.",
  }));
};

const sendUploadError = (err, res) => {
  if (!err.isUploadError) return null;

  return res.status(err.statusCode || 400).json(withRequestId(res, {
    status: err.status || "fail",
    code: err.code || "UPLOAD_ERROR",
    message: err.message || "Upload gagal diproses.",
  }));
};

const sendMulterError = (err, res) => {
  if (!(err instanceof multer.MulterError)) return null;

  if (err.code === "LIMIT_FILE_SIZE") {
    const personalLimitMb = Math.round(DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE / (1024 * 1024));
    const packageLimitMb = Math.round(DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE / (1024 * 1024));
    return res.status(400).json(withRequestId(res, {
      status: "fail",
      code: "LIMIT_FILE_SIZE",
      message: `Ukuran file terlalu besar. Maksimal ${personalLimitMb} MB untuk dokumen personal/group dan ${packageLimitMb} MB untuk package.`,
    }));
  }

  return res.status(400).json(withRequestId(res, {
    status: "fail",
    code: err.code,
    message: err.message,
  }));
};

const sendBaseError = (err, res) => {
  if (!(err instanceof BaseError)) return null;
  return res.status(err.statusCode).json(withRequestId(res, {
    status: err.status,
    code: err.code,
    message: err.message,
  }));
};

const sendInternalServerError = (err, res) => {
  const errorMessage = process.env.NODE_ENV === "production"
    ? "Terjadi kesalahan internal pada server."
    : err.message;

  return res.status(500).json(withRequestId(res, {
    status: "error",
    code: "INTERNAL_SERVER_ERROR",
    message: errorMessage,
    stack: process.env.NODE_ENV === "development" ? err.stack : undefined,
  }));
};

const errorHandler = (err, req, res, _next) => {
  _logError(err, req);

  return sendJsonSyntaxError(err, res)
    || sendPrismaKnownRequestError(err, res)
    || sendPrismaValidationError(err, res)
    || sendPrismaInitializationError(err, res)
    || sendUploadError(err, res)
    || sendMulterError(err, res)
    || sendBaseError(err, res)
    || sendInternalServerError(err, res);
};

export default errorHandler;
