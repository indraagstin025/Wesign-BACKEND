import BaseError from "../errors/BaseError.js";
import multer from "multer";
import { Prisma } from "@prisma/client";

const errorHandler = (err, req, res, next) => {
  if (process.env.NODE_ENV !== "production") {
    console.log("--- ERROR LOG ---");
    console.error(err);
    console.log("-----------------");
  } else {
    console.error(`ERROR: ${err.message}`);
  }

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

    // Prisma Client Connection Error
    if (err.code === "P1001") {
      return res.status(503).json({
        status: "error",
        code: "DATABASE_CONNECTION_ERROR",
        message: "Gagal menghubungkan ke layanan database. Silakan coba beberapa saat lagi.",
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
    let safeMessage = err.message;
    
    // [FIX] Global Scrubbing: Cegah kebocoran raw pesan Prisma yang tidak sengaja 
    // dibungkus ke dalam BaseError (misal: throw DatabaseError(`... ${error.message}`))
    if (
      safeMessage.includes("Can't reach database server") || 
      safeMessage.includes("Invalid prisma") ||
      safeMessage.includes("PrismaClientInitializationError")
    ) {
      safeMessage = "Gagal menghubungkan ke layanan database. Silakan coba beberapa saat lagi.";
    }

    return res.status(err.statusCode).json({
      status: err.status,
      code: err.code,
      message: safeMessage,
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
