/**
 * Jest manual mock untuk `pdfjs-dist/legacy/build/pdf.mjs`.
 *
 * pdfjs-dist mem-bundle module-nya dengan webpack ESM output (`export { ... }`)
 * yang tidak bisa di-parse oleh Jest + babel-jest (CJS runtime). Alih-alih
 * memaksa transform bundle 24k baris, kita stub dengan implementasi minimal
 * yang dipakai oleh `src/utils/pdfValidator.js`.
 *
 * Perilaku default: `getDocument().promise` me-return object dengan `numPages: 1`
 * dan `getPage().getTextContent()` yang me-return text non-empty — sehingga
 * `isPdfImageOnly()` me-return `false` (tidak image-only). Test yang butuh
 * skenario lain bisa override via `jest.mock("pdfjs-dist/legacy/build/pdf.mjs", ...)`.
 */

export const getDocument = ({ data } = {}) => {
  const pdf = {
    numPages: 1,
    getPage: async () => ({
      getTextContent: async () => ({
        items: [{ str: "stubbed text" }],
      }),
    }),
  };
  return { promise: Promise.resolve(pdf) };
};

// Constants yang mungkin di-reference lewat named export; stub minimal.
export const GlobalWorkerOptions = { workerSrc: null };
export const version = "stub";
