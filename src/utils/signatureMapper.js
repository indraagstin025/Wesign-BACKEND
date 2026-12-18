/**
 * @file signatureMapper.js
 * @description Helper untuk pemetaan deterministik signature rows ke payload PDF.
 *
 * ─── Kontrak ──────────────────────────────────────────────────────────────────
 * 1. Setiap signature (baik input maupun row dari DB) WAJIB memiliki:
 *      - pageNumber
 *      - positionX
 *      - positionY
 *      - signatureImageUrl
 * 2. Kombinasi keempat field tersebut WAJIB unik dalam satu request.
 *    Dua tanda tangan tidak boleh berada pada posisi persis sama dengan
 *    gambar yang sama — kalau itu terjadi, mapping tidak bisa deterministik.
 * 3. Jika kontrak di atas dilanggar, fungsi ini THROW. TIDAK ADA fallback
 *    berdasarkan urutan index, karena urutan array hasil repository.createMany
 *    tidak dijamin.
 *
 * ─── Sejarah ──────────────────────────────────────────────────────────────────
 * Versi sebelumnya memakai fallback `createdSignatures[index]` dan
 * `createdSignatures[0]`. Fallback ini secara silent bisa memetakan signature
 * ke ID yang salah (bug D-09), dan worst case menaruh semua tanda tangan di
 * posisi pertama. Sudah dihapus — sekarang fail loud.
 * ──────────────────────────────────────────────────────────────────────────────
 */
import CommonError from "../errors/CommonError.js";

const REQUIRED_FIELDS = [
  "pageNumber",
  "positionX",
  "positionY",
  "signatureImageUrl",
];

const COORDINATE_FIELDS = new Set(["positionX", "positionY"]);
const INTEGER_FIELDS = new Set(["pageNumber"]);

/**
 * Normalisasi satu bagian key.
 * - Null/undefined/empty string → null (dianggap tidak valid).
 * - Koordinat float (positionX/positionY) → fixed 6 desimal agar kebal terhadap
 *   selisih presisi float8 PostgreSQL (16 digit) vs V8 JavaScript (17 digit).
 * - pageNumber → angka terstandardisasi (1 dan "1" identik).
 * - Lainnya → String(value).
 */
const normalizeKeyPart = (field, value) => {
  if (value === null || value === undefined || value === "") return null;
  if (COORDINATE_FIELDS.has(field)) {
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    return num.toFixed(6);
  }
  if (INTEGER_FIELDS.has(field)) {
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    return String(num);
  }
  return String(value);
};

/**
 * Bangun composite key dari signature.
 * @returns {string|null} null jika salah satu field wajib tidak valid.
 */
const signatureKey = (sig) => {
  if (!sig || typeof sig !== "object") return null;

  const parts = REQUIRED_FIELDS.map((field) => normalizeKeyPart(field, sig[field]));
  if (parts.some((part) => part === null)) return null;

  return parts.join("|");
};

/**
 * Pastikan semua signature di array mapable dan tidak ada duplikat key.
 * @throws {CommonError.InternalServerError}
 */
const assertSignaturesAreMapable = (signatures, label) => {
  const seen = new Set();

  for (let i = 0; i < signatures.length; i += 1) {
    const key = signatureKey(signatures[i]);

    if (key === null) {
      throw CommonError.InternalServerError(
        `[signatureMapper] ${label}[${i}] tidak lengkap. ` +
          `Field wajib: ${REQUIRED_FIELDS.join(", ")}.`
      );
    }

    if (seen.has(key)) {
      throw CommonError.InternalServerError(
        `[signatureMapper] ${label} memiliki duplikat pada key="${key}". ` +
          "Setiap tanda tangan harus memiliki kombinasi " +
          "(pageNumber, positionX, positionY, signatureImageUrl) yang unik."
      );
    }

    seen.add(key);
  }
};

/**
 * Memetakan input signatures ke row yang berhasil dibuat di DB secara deterministik.
 *
 * @param {Array<object>} inputSignatures - Signature dari request user.
 * @param {Array<object>} createdSignatures - Row dari repository.createMany (WAJIB punya `id`).
 * @param {{ user?: object, auditData?: object, now?: Date }} [context]
 * @returns {Array<object>} Signature dengan `id` dari DB, urutan mengikuti inputSignatures.
 *
 * @throws {CommonError.InternalServerError} Jika:
 *   - salah satu array kosong / bukan array,
 *   - jumlah row ≠ jumlah input,
 *   - ada signature yang tidak lengkap field wajib,
 *   - ada duplikat key di input atau di row,
 *   - tidak ada row yang cocok dengan input.
 */
export const mapCreatedSignaturesForPdf = (
  inputSignatures,
  createdSignatures,
  { user, auditData, now } = {}
) => {
  if (!Array.isArray(inputSignatures) || inputSignatures.length === 0) {
    throw CommonError.InternalServerError(
      "[signatureMapper] inputSignatures harus array non-kosong."
    );
  }

  if (!Array.isArray(createdSignatures) || createdSignatures.length === 0) {
    throw CommonError.InternalServerError(
      "[signatureMapper] createdSignatures harus array non-kosong."
    );
  }

  if (createdSignatures.length !== inputSignatures.length) {
    throw CommonError.InternalServerError(
      `[signatureMapper] Jumlah row (${createdSignatures.length}) ` +
        `tidak sama dengan input (${inputSignatures.length}).`
    );
  }

  // 1. Validasi kedua sisi: lengkap dan unik.
  assertSignaturesAreMapable(inputSignatures, "inputSignatures");
  assertSignaturesAreMapable(createdSignatures, "createdSignatures");

  // 2. Bangun lookup table dari baris DB.
  const rowByKey = new Map();
  for (const row of createdSignatures) {
    if (!row || row.id === null || row.id === undefined) {
      throw CommonError.InternalServerError(
        "[signatureMapper] Row dari DB tidak memiliki `id`."
      );
    }
    rowByKey.set(signatureKey(row), row);
  }

  // 3. Petakan input → row, pertahankan urutan input.
  return inputSignatures.map((sig, index) => {
    const key = signatureKey(sig);
    const row = rowByKey.get(key);

    if (!row) {
      throw CommonError.InternalServerError(
        `[signatureMapper] Row untuk signature index=${index} (key="${key}") ` +
          "tidak ditemukan. Kemungkinan repository.createMany tidak mengembalikan " +
          "row yang sesuai dengan input."
      );
    }

    return {
      ...sig,
      id: row.id,
      signerName: user?.name,
      signerEmail: user?.email,
      signerPhone: user?.phoneNumber || null,
      ipAddress: auditData?.ipAddress,
      userAgent: auditData?.userAgent || row.userAgent || null,
      consentText: row.consentText || auditData?.consentText || null,
      consentTimestamp: row.consentTimestamp || now,
      signedAt: now,
    };
  });
};

export default {
  mapCreatedSignaturesForPdf,
};