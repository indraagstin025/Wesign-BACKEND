import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFString,
} from "pdf-lib";
import logger from "../../utils/logger.js";
import { assertSafeOutboundUrl, safeFetchBuffer } from "../../utils/urlValidator.js";
import DocumentError from "../../errors/DocumentError.js";
import CommonError from "../../errors/CommonError.js";
import { plainAddPlaceholder } from "@signpdf/placeholder-plain";
import {
  DEFAULT_BYTE_RANGE_PLACEHOLDER,
  SUBFILTER_ADOBE_PKCS7_DETACHED,
} from "@signpdf/utils";

const MAX_SIGNATURE_IMAGE_BYTES = 512 * 1024;
const DEFAULT_CRYPTO_SIGNATURE_HEX_LENGTH = 32768;

const isPngBytes = (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isJpegBytes = (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

export class PdfManipulationService {
  
  async loadPdfDoc(pdfBuffer) {
    try {
      return await PDFDocument.load(pdfBuffer);
    } catch (error) {
      if (error.message?.includes("is encrypted")) {
        throw DocumentError.EncryptedFileNotAllowed("Dokumen terenkripsi");
      }
      throw CommonError.InternalServerError(`Gagal memproses PDF: ${error.message}`);
    }
  }

  async savePdfVisualBytes(pdfDoc) {
    return await pdfDoc.save({
      useObjectStreams: false,
      addDefaultFonts: true,
    });
  }

  /**
   * Menyematkan cryptographic signature placeholder (/Type /Sig + Widget + AcroForm)
   * langsung ke object graph pdf-lib sebelum serialize.
   *
   * Mengatasi keterbatasan `@signpdf/placeholder-plain` yang sering gagal
   * ("Failed to locate object /Type /Catalog ...") pada PDF modern (Word, Canva,
   * Google Docs, Chrome Print-to-PDF, PDF 1.5+ dengan XRef stream / object number tinggi).
   */
  addCryptographicPlaceholderToDoc(
    pdfDoc,
    {
      reason = "Digitally Signed by WeSign",
      contactInfo = "no-reply@wesign.my.id",
      name = "WeSign System",
      location = "Indonesia",
      signatureHexLength = DEFAULT_CRYPTO_SIGNATURE_HEX_LENGTH,
    } = {},
  ) {
    const pages = pdfDoc.getPages();
    if (!pages.length) {
      throw CommonError.InternalServerError("PDF tidak memiliki halaman untuk ditandatangani.");
    }

    const firstPage = pages[0];
    const byteRange = PDFArray.withContext(pdfDoc.context);
    byteRange.push(PDFNumber.of(0));
    byteRange.push(PDFName.of(DEFAULT_BYTE_RANGE_PLACEHOLDER));
    byteRange.push(PDFName.of(DEFAULT_BYTE_RANGE_PLACEHOLDER));
    byteRange.push(PDFName.of(DEFAULT_BYTE_RANGE_PLACEHOLDER));

    // Penting: ByteRange WAJIB mendahului Contents agar @signpdf/signpdf dapat
    // menemukan `/Contents <...>` tepat setelah `/ByteRange [...]`.
    const signatureDict = pdfDoc.context.obj({
      Type: PDFName.of("Sig"),
      Filter: PDFName.of("Adobe.PPKLite"),
      SubFilter: PDFName.of(SUBFILTER_ADOBE_PKCS7_DETACHED),
      ByteRange: byteRange,
      Contents: PDFHexString.of("0".repeat(signatureHexLength)),
      Reason: PDFString.of(reason),
      M: PDFString.fromDate(new Date()),
      ContactInfo: PDFString.of(contactInfo),
      Name: PDFString.of(name),
      Location: PDFString.of(location),
    });
    const signatureDictRef = pdfDoc.context.register(signatureDict);

    const widgetDict = pdfDoc.context.obj({
      Type: PDFName.of("Annot"),
      Subtype: PDFName.of("Widget"),
      FT: PDFName.of("Sig"),
      Rect: [0, 0, 0, 0],
      V: signatureDictRef,
      T: PDFString.of(`WeSignSignature_${Date.now()}`),
      F: PDFNumber.of(132), // Print (4) + Locked (128)
      P: firstPage.ref,
    });
    const widgetDictRef = pdfDoc.context.register(widgetDict);

    // Tambahkan widget ke Annots halaman pertama
    const existingAnnots = firstPage.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (existingAnnots) {
      existingAnnots.push(widgetDictRef);
    } else {
      firstPage.node.set(PDFName.of("Annots"), pdfDoc.context.obj([widgetDictRef]));
    }

    // Daftarkan ke AcroForm (pertahankan fields eksisting bila dokumen sudah punya form)
    let acroForm = pdfDoc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
    if (!acroForm) {
      acroForm = pdfDoc.context.obj({
        SigFlags: PDFNumber.of(3), // SignaturesExist (1) | AppendOnly (2)
        Fields: [widgetDictRef],
      });
      pdfDoc.catalog.set(PDFName.of("AcroForm"), pdfDoc.context.register(acroForm));
    } else {
      acroForm.set(PDFName.of("SigFlags"), PDFNumber.of(3));
      const existingFields = acroForm.lookupMaybe(PDFName.of("Fields"), PDFArray);
      if (existingFields) {
        existingFields.push(widgetDictRef);
      } else {
        acroForm.set(PDFName.of("Fields"), pdfDoc.context.obj([widgetDictRef]));
      }
    }
  }

  /**
   * Menyematkan placeholder kriptografis lalu serialize PDF sebagai Buffer siap sign.
   */
  async savePdfWithCryptographicPlaceholder(pdfDoc, options = {}) {
    this.addCryptographicPlaceholderToDoc(pdfDoc, options);
    const bytes = await this.savePdfVisualBytes(pdfDoc);
    return Buffer.from(bytes);
  }

  addCryptographicPlaceholder(pdfVisualBytes) {
    return plainAddPlaceholder({
      pdfBuffer: Buffer.from(pdfVisualBytes),
      reason: "Digitally Signed by WeSign",
      contactInfo: "no-reply@wesign.my.id",
      name: "WeSign System",
      location: "Indonesia",
      signatureLength: DEFAULT_CRYPTO_SIGNATURE_HEX_LENGTH,
    });
  }

  async getSignatureImageBytes(url, logPrefix) {
    if (url.startsWith("data:image/")) {
      const base64Data = url.replace(/^data:image\/[a-z+]+;base64,/, "");
      return Buffer.from(base64Data, "base64");
    }

    if (url.startsWith("https://")) {
      try {
        await assertSafeOutboundUrl(url);
      } catch (err) {
        logger.warn(`${logPrefix} URL ditolak SSRF guard: ${err.message}. Skipped.`);
        return null;
      }
      try {
        return await safeFetchBuffer(url, { timeoutMs: 5000, maxBytes: MAX_SIGNATURE_IMAGE_BYTES });
      } catch (err) {
        logger.warn(`${logPrefix} Gagal fetch image: ${err.message}. Skipped.`);
        return null;
      }
    }

    logger.warn(`${logPrefix} Format signatureImageUrl tidak dikenali (harus data URI atau https://). Skipped.`);
    return null;
  }

  async embedSignatureImageBytes(pdfDoc, imageBytes) {
    if (isPngBytes(imageBytes)) {
      return { embeddedImage: await pdfDoc.embedPng(imageBytes), imageMime: "png" };
    }
    if (isJpegBytes(imageBytes)) {
      return { embeddedImage: await pdfDoc.embedJpg(imageBytes), imageMime: "jpeg" };
    }
    try {
      return { embeddedImage: await pdfDoc.embedPng(imageBytes), imageMime: "png" };
    } catch {
      return { embeddedImage: await pdfDoc.embedJpg(imageBytes), imageMime: "jpeg" };
    }
  }

  async resolveSignatureImage({ pdfDoc, sig, signatureImageCache, logPrefix }) {
    const url = sig.signatureImageUrl;
    if (signatureImageCache.has(url)) return signatureImageCache.get(url);

    let imageBytes = await this.getSignatureImageBytes(url, logPrefix);
    if (!imageBytes) return null;

    if (imageBytes.length > MAX_SIGNATURE_IMAGE_BYTES) {
      logger.warn(
        `${logPrefix} Signature image terlalu besar (${(imageBytes.length / 1024).toFixed(0)}KB > 512KB). Skipped.`,
      );
      return null;
    }

    try {
      const { embeddedImage, imageMime } = await this.embedSignatureImageBytes(pdfDoc, imageBytes);
      const dataUri = `data:image/${imageMime};base64,${imageBytes.toString("base64")}`;
      const resolvedImage = { embeddedImage, dataUri };
      signatureImageCache.set(url, resolvedImage);
      return resolvedImage;
    } catch (err) {
      logger.warn(`${logPrefix} Gagal embed signature image: ${err.message}. Skipped.`);
      return null;
    }
  }

  async prepareSignaturesWithImages({ pdfDoc, signaturesToEmbed, logPrefix }) {
    const signatureImageCache = new Map();
    const signaturesToEmbedWithImages = [];

    for (const sig of signaturesToEmbed) {
      if (!sig.signatureImageUrl || !sig.width || !sig.height) {
        signaturesToEmbedWithImages.push(null);
        continue;
      }
      const resolvedImage = await this.resolveSignatureImage({ pdfDoc, sig, signatureImageCache, logPrefix });
      signaturesToEmbedWithImages.push(
        resolvedImage
          ? {
              ...sig,
              embeddedImage: resolvedImage.embeddedImage,
              _resolvedDataUri: resolvedImage.dataUri,
            }
          : null,
      );
    }
    signatureImageCache.clear();
    return signaturesToEmbedWithImages;
  }

  createLockedStampAnnotation(pdfDoc, page, embeddedImage, x, y, width, height) {
    const bbox = pdfDoc.context.obj([PDFNumber.of(0), PDFNumber.of(0), PDFNumber.of(width), PDFNumber.of(height)]);
    const xObjectMap = pdfDoc.context.obj({ Im0: embeddedImage.ref });
    const resources = pdfDoc.context.obj({ XObject: xObjectMap });
    const content = `q\n${width} 0 0 ${height} 0 0 cm /Im0 Do\nQ\n`;
    const formStream = pdfDoc.context.flateStream(Buffer.from(content), {
      Type: PDFName.of("XObject"),
      Subtype: PDFName.of("Form"),
      BBox: bbox,
      Resources: resources,
    });
    const formRef = pdfDoc.context.register(formStream);
    const apDict = pdfDoc.context.obj({ N: formRef });
    const annotDict = pdfDoc.context.obj({
      Type: PDFName.of("Annot"),
      Subtype: PDFName.of("Stamp"),
      Rect: pdfDoc.context.obj([
        PDFNumber.of(x),
        PDFNumber.of(y),
        PDFNumber.of(x + width),
        PDFNumber.of(y + height),
      ]),
      AP: apDict,
      F: PDFNumber.of(196),
    });
    const annotRef = pdfDoc.context.register(annotDict);
    const annots = page.node.Annots();
    if (annots) {
      annots.push(annotRef);
    } else {
      page.node.set(PDFName.of("Annots"), pdfDoc.context.obj([annotRef]));
    }
  }

  drawVisualSignatures(pdfDoc, signaturesToEmbedWithImages) {
    for (const sig of signaturesToEmbedWithImages) {
      if (!sig) continue;

      const pageIndex = sig.pageNumber - 1;
      if (pageIndex < 0 || pageIndex >= pdfDoc.getPageCount()) continue;

      const page = pdfDoc.getPage(pageIndex);
      const { width: pw, height: ph } = page.getSize();

      const boxWidth = sig.width * pw;
      const boxHeight = sig.height * ph;

      const { width: imgWidth, height: imgHeight } = sig.embeddedImage.size();
      const imgRatio = imgWidth / imgHeight;
      const boxRatio = boxWidth / boxHeight;

      let finalWidth, finalHeight;
      if (imgRatio > boxRatio) {
        finalWidth = boxWidth;
        finalHeight = finalWidth / imgRatio;
      } else {
        finalHeight = boxHeight;
        finalWidth = finalHeight * imgRatio;
      }

      const offsetX = (boxWidth - finalWidth) / 2;
      const offsetY = (boxHeight - finalHeight) / 2;

      const x = sig.positionX * pw + offsetX;
      const yFromTop = sig.positionY * ph + offsetY;
      const y = ph - yFromTop - finalHeight;

      this.createLockedStampAnnotation(pdfDoc, page, sig.embeddedImage, x, y, finalWidth, finalHeight);
    }
  }
}
