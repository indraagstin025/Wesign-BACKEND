/**
 * @file idUtils.js
 * @description Helper murni untuk perbandingan dan normalisasi ID secara aman.
 */

/**
 * Membandingkan dua ID (string, number, UUID, dll) dengan aman.
 * Menghindari bug akibat mismatch tipe data (mis. number vs string).
 *
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
export const isSameId = (a, b) => {
  if (a === null || a === undefined || b === null || b === undefined) {
    return false;
  }
  return String(a) === String(b);
};

export default {
  isSameId,
};
