import { validationResult } from "express-validator";

/**
 * Middleware untuk mengevaluasi hasil validasi dari express-validator.
 * Mengembalikan HTTP 400 dengan daftar error bila validasi gagal.
 * Kompatibel dengan express-validator v7 (menggunakan err.path || err.param).
 */
export const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const requestId = res.locals?.requestId;
    const responsePayload = {
      status: "fail",
      code: "VALIDATION_ERROR",
      message: "Validasi input gagal. Periksa data yang dikirimkan.",
      errors: errors.array().map((err) => ({
        field: err.path || err.param || "unknown",
        message: err.msg,
      })),
    };

    if (requestId) {
      responsePayload.requestId = requestId;
    }

    return res.status(400).json(responsePayload);
  }
  return next();
};

export default validate;