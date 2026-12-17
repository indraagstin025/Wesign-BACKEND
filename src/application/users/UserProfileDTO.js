/**
 * Field profil yang boleh ditulis melalui endpoint user sendiri.
 *
 * Daftar ini adalah satu-satunya sumber kebenaran untuk allowlist.
 * Field sensitif (isSuperAdmin, userStatus, email, password, isVerified,
 * deletedAt, googleId, authProvider) tidak boleh masuk ke sini.
 */
export const PROFILE_UPDATE_FIELDS = Object.freeze([
  "name",
  "phoneNumber",
  "title",
  "company",
  "address",
]);

/**
 * Mengambil hanya field profil yang diizinkan dari input mentah.
 *
 * @param {object} input
 * @returns {object}
 */
export function toProfileUpdateDTO(input = {}) {
  const result = {};
  if (!input || typeof input !== "object") return result;

  for (const field of PROFILE_UPDATE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, field) && input[field] !== undefined) {
      result[field] = input[field];
    }
  }

  return result;
}

export default toProfileUpdateDTO;
