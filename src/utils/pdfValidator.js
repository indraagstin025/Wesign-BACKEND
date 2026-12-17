import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import logger from "./logger.js";

/**
 * Memeriksa apakah buffer dari sebuah file PDF terenkripsi (terproteksi password).
 * 
 * @param {Buffer} pdfBuffer Buffer dari file PDF.
 * @returns {Promise<boolean>} True jika terenkripsi.
 */
export const isPdfEncrypted = async (pdfBuffer) => {
  try {
    // pdf-lib akan melempar EncryptedPDFError jika file dikunci
    await PDFDocument.load(pdfBuffer, { ignoreEncryption: false });
    return false;
  } catch (error) {
    if (error.name === 'EncryptedPDFError' || error.message?.includes('encrypted')) {
      return true;
    }
    // Jika error lain (bukan enkripsi), biarkan proses validasi selanjutnya menangani
    return false;
  }
};

/**
 * Memeriksa apakah PDF murni berisi gambar (Scanned/Image-only).
 * Kriteria: Jika total karakter dari semua halaman adalah 0.
 * 
 * @param {Buffer} pdfBuffer Buffer dari file PDF.
 * @returns {Promise<boolean>} True jika image-only.
 */
export const isPdfImageOnly = async (pdfBuffer) => {
  try {
    const data = new Uint8Array(pdfBuffer);
    const loadingTask = pdfjs.getDocument({
      data,
      useWorkerFetch: false,
      isEvalSupported: false,
      useSystemFonts: true
    });

    const pdf = await loadingTask.promise;
    const numPages = pdf.numPages;
    let totalTextLength = 0;

    // Cek maksimal 3 halaman pertama untuk efisiensi jika dokumen sangat besar
    const pagesToCheck = Math.min(numPages, 5);
    
    for (let i = 1; i <= pagesToCheck; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const strings = textContent.items.map(item => item.str);
      totalTextLength += strings.join('').trim().length;
    }

    // Jika setelah dicek (beberapa halaman awal) tidak ada teks sama sekali
    return totalTextLength === 0;
  } catch (error) {
    logger.error(`[pdfValidator] Gagal deteksi text content: ${error.message}`);
    return false; // Fallback ke false jika gagal parse
  }
};