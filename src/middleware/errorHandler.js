import BaseError from "../errors/BaseError.js";
import multer from "multer";
import { Prisma } from "@prisma/client";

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
 * @private
 */
const _logError = (err, req) => {
  const isProduction = process.env.NODE_ENV === "production";
  const payload = {
    timestamp: new Date().toISOString(),
    level: "error",
    method: req.method,
    path: req.originalUrl,
    userId: req.user?.id,
    fingerprint: req.fingerprint,
    error: {
      name: err.name,
      message: err.message,
      code: err.code,
      // Stack hanya di non-production untuk hindari leak path/struktur internal
      stack: isProduction ? undefined : err.stack,
    },
  };
  console.error(JSON.stringify(payload));
};

const errorHandler = (err, req, res, next) => {
  _logError(err, req);

  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({
      status: "fail",
      code: "INVALID_JSON_FORMAT",
      message: "Format JSON yang dikirim tidak valid. Cek kembali tanda kurung atau koma.",
    });
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") {
      const field = err.meta?.target ? err.meta.target.join(", ") : "Field";
      return res.status(409).json({
        status: "fail",
        code: "DATA_CONFLICT",
        message: `Data pada ${field} sudah terdaftar. Gunakan data lain.`,
      });
    }

    if (err.code === "P2025") {
      return res.status(404).json({
        status: "fail",
        code: "RESOURCE_NOT_FOUND",
        message: "Data yang ingin diakses atau diubah tidak ditemukan.",
      });
    }

    // Default handling for other Prisma Known Errors
    return res.status(400).json({
      status: "fail",
      code: "DATABASE_REQUEST_ERROR",
      message: "Terjadi kesalahan dalam permintaan data ke database.",
    });
  }

  if (err instanceof Prisma.PrismaClientValidationError) {
    return res.status(400).json({
      status: "fail",
      code: "INVALID_DATA_FORMAT",
      message: "Format data atau filter yang dikirimkan tidak sesuai dengan kriteria sistem.",
    });
  }

  if (err instanceof Prisma.PrismaClientInitializationError) {
    return res.status(503).json({
      status: "error",
      code: "DATABASE_CONNECTION_ERROR",
      message: "Gagal menghubungkan ke layanan database. Silakan coba beberapa saat lagi.",
    });
  }

  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        status: "fail",
        code: "LIMIT_FILE_SIZE",
        message: `Ukuran file terlalu besar. Maksimal ${process.env.MAX_FILE_SIZE_MB || 5} MB.`,
      });
    }
    return res.status(400).json({
      status: "fail",
      code: err.code,
      message: err.message,
    });
  }

  if (err instanceof BaseError) {
    return res.status(err.statusCode).json({
      status: err.status,
      code: err.code,
      message: err.message,
    });
  }

  const errorMessage = process.env.NODE_ENV === "production" ? "Terjadi kesalahan internal pada server." : err.message;

  return res.status(500).json({
    status: "error",
    code: "INTERNAL_SERVER_ERROR",
    message: errorMessage,

    stack: process.env.NODE_ENV === "development" ? err.stack : undefined,
  });
};

export default errorHandler;
