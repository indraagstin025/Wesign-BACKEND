/**
 * @module AuditTrailGenerator
 * @description Generator halaman Audit Trail untuk PDF yang ditandatangani.
 *
 * Mendukung 2 mode:
 * - EMBEDDED: Halaman audit trail ditambahkan di akhir dokumen yang di-sign
 * - SEPARATE: Audit trail di-generate sebagai PDF terpisah (file sendiri)
 *
 * Layout referensi: iLovePDF Signature Audit Trail
 * Struktur: Page 1 (Document Evidence) → Page 2 (Participants) → Page 3 (Terms)
 */

import crypto from "node:crypto";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import QRCode from "qrcode";
import logger from "../../utils/logger.js";

// ─── Constants ──────────────────────────────────────────────────────────────

const TZ_OPTIONS = { timeZone: "Asia/Jakarta" };
const LOCALE = "id-ID";
const MARGIN = 50;
const FOOTER_Y = 30;
const HEADER_COLOR = rgb(0.1, 0.58, 0.42); // Emerald-ish green
const GRAY = rgb(0.5, 0.5, 0.5);
const DARK = rgb(0.15, 0.15, 0.15);
const MEDIUM = rgb(0.35, 0.35, 0.35);
const LIGHT = rgb(0.6, 0.6, 0.6);
const LINK_COLOR = rgb(0.1, 0.4, 0.8);

// Alfabet alfanumerik aman tanpa karakter ambigu (0/O/1/I) → 32^8 = 40-bit entropy.
const ACCESS_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ACCESS_CODE_LENGTH = 8;

/**
 * Menghasilkan Access Code (PIN verifikasi) 8 karakter alfanumerik tanpa
 * karakter ambigu menggunakan CSPRNG (`crypto.randomInt`).
 */
export function generateAccessCode(length = ACCESS_CODE_LENGTH) {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += ACCESS_CODE_ALPHABET[crypto.randomInt(0, ACCESS_CODE_ALPHABET.length)];
  }
  return out;
}

/**
 * Factory bersama untuk membangun payload Audit Trail agar jalur sync
 * (`PdfService`) dan background worker (`PdfSigningCore`) selalu konsisten.
 */
export function buildAuditTrailDataFactory({
  version,
  pdfDoc,
  signaturesToEmbed,
  options = {},
  dataUriById = new Map(),
  certificateMeta = null,
}) {
  const buildAuditSigner = (sig) => ({
    name: sig.signerName || "Unknown Signer",
    email: sig.signerEmail || "-",
    phoneNumber: sig.signerPhone || null,
    ipAddress: sig.ipAddress || "-",
    userAgent: sig.userAgent || null,
    pageNumber: sig.pageNumber || null,
    consentText: sig.consentText || null,
    consentTimestamp: sig.consentTimestamp || sig.signedAt || sig.createdAt || null,
    signedAt: sig.signedAt || sig.createdAt || new Date(),
    signerId: sig.id || null,
    method: sig.method || "canvas",
    verificationMethod: sig.verificationMethod || "Email, Account Authentication",
    signatureImageUrl: dataUriById.get(sig.id) || sig.signatureImageUrl || null,
  });

  const nextVersionNumber = Number.isFinite(Number(version?.versionNumber))
    ? Number(version.versionNumber) + 1
    : null;

  return ({ signedHash = null, accessCode = null } = {}) => ({
    documentTitle: version.document?.title || "Untitled Document",
    documentId: version.document?.id || version.documentId,
    documentVersion: nextVersionNumber,
    originalHash: version.hash || "-",
    signedHash,
    pageCount: pdfDoc.getPageCount(),
    proposerName: signaturesToEmbed[0]?.signerName || "Unknown",
    proposerEmail: signaturesToEmbed[0]?.signerEmail || "-",
    requestId: signaturesToEmbed[0]?.id || "-",
    verificationUrl: options.verificationUrl,
    accessCode,
    createdAt: options.createdAt || new Date(),
    completedAt: new Date(),
    ipAddress: signaturesToEmbed[0]?.ipAddress || "-",
    certificateIssuer: certificateMeta?.issuer || null,
    certificateSerial: certificateMeta?.serialNumber || null,
    certificateAlgorithm: certificateMeta?.algorithm || "SHA-256 / RSA (PKCS#12)",
    signers: signaturesToEmbed
      .filter((sig) => (sig.category || "signing") === "signing")
      .map(buildAuditSigner),
  });
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * StandardFonts Helvetica hanya mendukung encoding WinAnsi (Latin-1 dasar).
 * Sanitasi karakter di luar rentang aman agar `page.drawText` tidak pernah crash
 * karena User-Agent / judul / consent yang mengandung karakter Unicode eksotis.
 */
function safePdfText(value, fallback = "-") {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "?")
    .trim() || fallback;
}

function formatDateWib(date) {
  if (!date) return "Waktu tidak tercatat";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "Waktu tidak tercatat";
  return parsed.toLocaleString(LOCALE, {
    ...TZ_OPTIONS,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }) + " WIB";
}

function formatDateUtcIso(date) {
  if (!date) return "";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function formatDateCompactDual(date) {
  if (!date) return "Waktu tidak tercatat";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "Waktu tidak tercatat";
  const wib = parsed.toLocaleString(LOCALE, {
    ...TZ_OPTIONS,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const utcTime = parsed.toISOString().slice(11, 16);
  return `${wib} WIB (${utcTime} UTC)`;
}

function formatDateFullDual(date) {
  if (!date) return "Waktu tidak tercatat";
  const wib = formatDateWib(date);
  const utc = formatDateUtcIso(date);
  return utc ? `${wib} / ${utc}` : wib;
}

function truncate(str, max = 70) {
  const safe = safePdfText(str, "-");
  return safe.length > max ? safe.substring(0, max - 3) + "..." : safe;
}

function wrapText(text, maxChars = 90) {
  const safe = safePdfText(text, "");
  if (!safe) return [];
  const lines = [];
  let remaining = safe;
  while (remaining.length > 0) {
    if (remaining.length <= maxChars) {
      lines.push(remaining);
      break;
    }
    const slice = remaining.substring(0, maxChars);
    const lastSpace = slice.lastIndexOf(" ");
    const chunk = lastSpace > 0 ? remaining.substring(0, lastSpace) : slice;
    lines.push(chunk);
    remaining = remaining.substring(chunk.length).trimStart();
  }
  return lines;
}

// ─── Types ──────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} AuditTrailData
 * @property {string} documentTitle
 * @property {string} documentId
 * @property {string} originalHash - SHA-256 hash dokumen asli
 * @property {string} [signedHash] - SHA-256 hash dokumen signed (untuk mode separate)
 * @property {number} pageCount
 * @property {string} proposerName
 * @property {string} proposerEmail
 * @property {string} requestId
 * @property {string} verificationUrl
 * @property {string} accessCode
 * @property {Date} createdAt
 * @property {Date} completedAt
 * @property {string} ipAddress
 * @property {Array<AuditSigner>} signers
 */

/**
 * @typedef {Object} AuditSigner
 * @property {string} name
 * @property {string} email
 * @property {string} [phoneNumber]
 * @property {string} [ipAddress]
 * @property {Date} [signedAt]
 * @property {string} [signerId]
 * @property {string} [method] - canvas / qrcode
 * @property {string} [verificationMethod] - "Email, Account Authentication"
 * @property {string} [signatureImageUrl] - base64 PNG untuk preview
 */

// ─── Main Class ─────────────────────────────────────────────────────────────

export class AuditTrailGenerator {
  /**
   * Generate halaman audit trail dan tambahkan ke PDFDocument yang sudah ada.
   */
  async embedInDocument(pdfDoc, data) {
    const fonts = {
      regular: await pdfDoc.embedFont(StandardFonts.Helvetica),
      bold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
    };

    const ctx = { pdfDoc, fonts, data, width: 0, height: 0 };

    // ═══ PAGE 1: Document Evidence & Access ═══
    let { page, yPos } = this._newPage(pdfDoc, ctx, fonts);
    yPos = this._drawDocumentEvidence(page, fonts, yPos, ctx.width, data);
    yPos = this._drawHashSection(page, fonts, yPos, ctx.width, data);
    await this._drawQrSection(pdfDoc, page, fonts, yPos, ctx.width, data);
    this._drawPageFooter(page, fonts, data.documentId, ctx.width);

    // ═══ PAGE 2: Participants ═══
    ({ page, yPos } = this._newPage(pdfDoc, ctx, fonts));
    await this._drawParticipantsPage(pdfDoc, page, fonts, yPos, ctx.width, data, ctx);

    // ═══ PAGE 3: Terms Definitions ═══
    ({ page, yPos } = this._newPage(pdfDoc, ctx, fonts));
    this._drawTermsPage(pdfDoc, page, fonts, yPos, ctx.width, data, ctx);
  }

  /**
   * Generate audit trail sebagai PDF terpisah.
   */
  async generateSeparate(data) {
    const pdfDoc = await PDFDocument.create();
    await this.embedInDocument(pdfDoc, data);
    const bytes = await pdfDoc.save();
    return Buffer.from(bytes);
  }

  // ─── Page Management ──────────────────────────────────────────────────────

  _newPage(pdfDoc, ctx, fonts) {
    const page = pdfDoc.addPage();
    const { width, height } = page.getSize();
    ctx.width = width;
    ctx.height = height;
    const yPos = this._drawPageHeader(page, fonts, width, height);
    return { page, yPos };
  }

  /** AUDIT-19: Header konsisten di setiap halaman */
  _drawPageHeader(page, fonts, width, height) {
    const yPos = height - 35;
    page.drawText("WeSign", { x: MARGIN, y: yPos, size: 14, font: fonts.bold, color: DARK });
    page.drawText("Audit Trail", { x: width - MARGIN - 70, y: yPos, size: 14, font: fonts.bold, color: HEADER_COLOR });
    const lineY = yPos - 12;
    page.drawLine({ start: { x: MARGIN, y: lineY }, end: { x: width - MARGIN, y: lineY }, thickness: 1.5, color: HEADER_COLOR });
    return lineY - 25;
  }

  /** AUDIT-19: Footer konsisten di setiap halaman */
  _drawPageFooter(page, fonts, documentId, width) {
    page.drawLine({ start: { x: MARGIN, y: FOOTER_Y + 10 }, end: { x: width - MARGIN, y: FOOTER_Y + 10 }, thickness: 0.5, color: rgb(0.9, 0.9, 0.9) });
    page.drawText(
      `Audit trail issued by WeSign. Document ID: ${documentId || "-"}`,
      { x: MARGIN, y: FOOTER_Y, size: 7, font: fonts.regular, color: LIGHT }
    );
  }

  // ─── Page 1: Document Evidence ────────────────────────────────────────────

  _drawDocumentEvidence(page, fonts, yPos, width, data) {
    // Section title
    page.drawText("Document Evidence and Access", { x: MARGIN, y: yPos, size: 15, font: fonts.bold, color: DARK });
    yPos -= 20;

    // Intro text (tanpa garis — lebih bersih)
    page.drawText(
      "This Audit Trail serves as an attestation documenting the willingness and compliance of the individual(s) in the signing process.",
      { x: MARGIN, y: yPos, size: 8, font: fonts.regular, color: GRAY }
    );
    yPos -= 25;

    // Two-column info box
    const leftX = MARGIN + 8;
    const rightX = width / 2 + 8;
    const lineH = 15;

    const certSummary = data.certificateIssuer
      ? `${truncate(data.certificateIssuer, 18)}${data.certificateSerial ? ` (SN:${truncate(data.certificateSerial, 10)})` : ""}`
      : "Self-Signed PKCS#12";

    const docLabel = data.documentVersion
      ? `${truncate(data.documentTitle, 24)} (v${data.documentVersion})`
      : truncate(data.documentTitle, 30);

    const leftItems = [
      ["Proposer Name:", truncate(data.proposerName, 28)],
      ["Proposer Email:", truncate(data.proposerEmail, 28)],
      ["Created on:", formatDateCompactDual(data.createdAt)],
      ["Completed on:", formatDateCompactDual(data.completedAt)],
      ["IP Address:", truncate(data.ipAddress, 28)],
      ["Request ID:", truncate(data.requestId, 28)],
    ];

    const rightItems = [
      ["Signature Type:", "Uncertified (PP 71/2019 Art. 60)"],
      ["Digital Seal:", truncate(data.certificateAlgorithm || "SHA-256 / RSA (PKCS#12)", 28)],
      ["Certificate:", truncate(certSummary, 28)],
      ["Signers:", String(data.signers?.length || 0)],
      ["Document:", docLabel],
      ["Pages:", `${data.pageCount} pages`],
    ];

    // Draw border box
    const boxHeight = Math.max(leftItems.length, rightItems.length) * lineH + 20;
    page.drawRectangle({ x: MARGIN, y: yPos - boxHeight, width: width - MARGIN * 2, height: boxHeight, borderColor: rgb(0.88, 0.88, 0.88), borderWidth: 0.5, color: rgb(0.98, 0.98, 0.98) });

    yPos -= 15;
    const maxRows = Math.max(leftItems.length, rightItems.length);
    for (let i = 0; i < maxRows; i++) {
      if (leftItems[i]) {
        page.drawText(leftItems[i][0], { x: leftX, y: yPos, size: 8, font: fonts.bold, color: DARK });
        page.drawText(safePdfText(leftItems[i][1]), { x: leftX + 76, y: yPos, size: 7.5, font: fonts.regular, color: MEDIUM });
      }
      if (rightItems[i]) {
        page.drawText(rightItems[i][0], { x: rightX, y: yPos, size: 8, font: fonts.bold, color: DARK });
        page.drawText(safePdfText(rightItems[i][1]), { x: rightX + 74, y: yPos, size: 7.5, font: fonts.regular, color: MEDIUM });
      }
      yPos -= lineH;
    }

    yPos -= 20;
    return yPos;
  }

  _drawHashSection(page, fonts, yPos, width, data) {
    // Original hash
    page.drawRectangle({ x: MARGIN, y: yPos - 45, width: width - MARGIN * 2, height: 45, borderColor: rgb(0.88, 0.88, 0.88), borderWidth: 0.5, color: rgb(0.98, 0.98, 0.98) });
    yPos -= 12;
    page.drawText("ORIGINAL DOCUMENT HASH (SHA256):", { x: MARGIN + 10, y: yPos, size: 8, font: fonts.bold, color: MEDIUM });
    yPos -= 14;
    page.drawText(`${truncate(data.documentTitle, 60)} (${data.pageCount} pages)`, { x: MARGIN + 15, y: yPos, size: 9, font: fonts.bold, color: DARK });
    yPos -= 12;
    page.drawText(data.originalHash || "-", { x: MARGIN + 15, y: yPos, size: 7.5, font: fonts.regular, color: GRAY });
    yPos -= 20;

    // Signed hash (AUDIT-14)
    if (data.signedHash) {
      page.drawRectangle({ x: MARGIN, y: yPos - 45, width: width - MARGIN * 2, height: 45, borderColor: rgb(0.85, 0.85, 0.85), borderWidth: 0.5, color: rgb(0.96, 0.96, 0.96) });
      yPos -= 12;
      page.drawText("SIGNED DOCUMENT HASH (SHA256):", { x: MARGIN + 10, y: yPos, size: 8, font: fonts.bold, color: MEDIUM });
      yPos -= 14;
      page.drawText(`${truncate(data.documentTitle, 55)}_signed.pdf`, { x: MARGIN + 15, y: yPos, size: 9, font: fonts.bold, color: DARK });
      yPos -= 12;
      page.drawText(data.signedHash, { x: MARGIN + 15, y: yPos, size: 7.5, font: fonts.regular, color: GRAY });
      yPos -= 20;
    }

    yPos -= 10;
    return yPos;
  }

  async _drawQrSection(pdfDoc, page, fonts, yPos, width, data) {
    if (!data.verificationUrl) return yPos;

    try {
      const qrDataUrl = await QRCode.toDataURL(data.verificationUrl, { width: 200, margin: 1 });
      const qrBytes = Buffer.from(qrDataUrl.split(",")[1], "base64");
      const embeddedQr = await pdfDoc.embedPng(qrBytes);

      const qrSize = 75;
      page.drawImage(embeddedQr, { x: MARGIN, y: yPos - qrSize, width: qrSize, height: qrSize });

      const textX = MARGIN + qrSize + 20;
      let textY = yPos - 8;

      page.drawText("If this document is printed, scan the QR code or type this URL to check the validity of the signature.", {
        x: textX, y: textY, size: 8, font: fonts.regular, color: GRAY,
      });
      textY -= 20;
      page.drawText(`URL: ${truncate(data.verificationUrl, 65)}`, { x: textX, y: textY, size: 8, font: fonts.bold, color: LINK_COLOR });
      textY -= 16;
      page.drawText(`CODE: ${data.accessCode}`, { x: textX, y: textY, size: 11, font: fonts.bold, color: DARK });

      yPos -= qrSize + 15;
    } catch (err) {
      logger.error(`[AuditTrail] Gagal render QR: ${err.message}`);
    }

    return yPos;
  }

  // ─── Page 2: Participants ─────────────────────────────────────────────────

  async _drawParticipantsPage(pdfDoc, page, fonts, yPos, width, data, ctx) {
    page.drawText("Participants", { x: MARGIN, y: yPos, size: 15, font: fonts.bold, color: DARK });
    yPos -= 8;
    page.drawLine({ start: { x: MARGIN, y: yPos }, end: { x: width - MARGIN, y: yPos }, thickness: 0.5, color: rgb(0.85, 0.85, 0.85) });
    yPos -= 10;
    page.drawText(
      "Tables below show the major events of every participant. Information on each role and action is available in the Terms Definitions.",
      { x: MARGIN, y: yPos, size: 8, font: fonts.regular, color: GRAY }
    );
    yPos -= 30;

    // Helper: new page if overflow
    const checkOverflow = (needed = 100) => {
      if (yPos < needed + FOOTER_Y + 15) {
        this._drawPageFooter(page, fonts, data.documentId, width);
        const result = this._newPage(pdfDoc, ctx, fonts, data);
        page = result.page;
        yPos = result.yPos;
      }
    };

    // ── Proposer ──
    checkOverflow(95);
    page.drawText(safePdfText(data.proposerName, "Unknown"), { x: MARGIN, y: yPos, size: 12, font: fonts.bold, color: DARK });
    yPos -= 15;
    page.drawText("Role: Proposer", { x: MARGIN, y: yPos, size: 9, font: fonts.bold, color: MEDIUM });
    yPos -= 13;
    page.drawText(`Email: ${safePdfText(data.proposerEmail)}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
    yPos -= 13;
    page.drawText("Verification checks: Email, Account Authentication", { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
    yPos -= 18;
    yPos = this._drawActionTable(page, fonts, yPos, width, [
      { action: "Created", ip: safePdfText(data.ipAddress), timestamp: formatDateFullDual(data.createdAt) },
    ]);
    yPos -= 32;

    // ── Each Signer ──
    for (const signer of (data.signers || [])) {
      checkOverflow(210);

      // Signer name + signature preview (AUDIT-17)
      page.drawText(safePdfText(signer.name, "Unknown Signer"), { x: MARGIN, y: yPos, size: 12, font: fonts.bold, color: DARK });

      // Signature preview image (AUDIT-17) — right-aligned, aspect-ratio preserved
      await this._tryDrawSignerSignaturePreview(pdfDoc, page, fonts, width, yPos, signer);

      yPos = this._drawSignerIdentity(page, fonts, yPos, signer);

      if (signer.consentText) {
        checkOverflow(65);
        yPos = this._drawConsentBox(page, fonts, yPos, width, signer);
      }

      yPos -= 14;
      yPos = this._drawActionTable(page, fonts, yPos, width, [
        { action: "Signed", ip: safePdfText(signer.ipAddress), timestamp: formatDateFullDual(signer.signedAt || signer.createdAt) },
      ]);
      yPos -= 30;
    }

    this._drawPageFooter(page, fonts, data.documentId, width);
    return yPos;
  }

  /**
   * @private
   * Embed gambar preview signature dari data URI base64. Mengembalikan
   * embedded image atau `null`. Hanya menerima data URI (bukan https) —
   * pdfService sudah pre-resolve URL https ke data URI sebelum pass ke sini.
   * Throw error dengan pesan `non-data-uri-skip` / `invalid-size` untuk
   * skip senyap.
   */
  async _embedSignaturePreviewImage(pdfDoc, signatureImageUrl) {
    if (!signatureImageUrl) return null;

    const url = signatureImageUrl;
    if (!url.startsWith("data:image/")) {
      // Defensive: skip kalau bukan data URI — generator tidak fetch.
      throw new Error("non-data-uri-skip");
    }
    // Strip prefix `data:image/{png|jpeg|jpg|...};base64,`
    const imgData = url.replace(/^data:image\/[a-z+]+;base64,/, "");
    const imgBytes = Buffer.from(imgData, "base64");
    if (imgBytes.length === 0 || imgBytes.length >= 512 * 1024) {
      throw new Error("invalid-size");
    }

    // Detect format dari magic bytes (sama pattern dengan pdfService).
    if (imgBytes[0] === 0x89 && imgBytes[1] === 0x50 && imgBytes[2] === 0x4E && imgBytes[3] === 0x47) {
      return pdfDoc.embedPng(imgBytes);
    }
    if (imgBytes[0] === 0xFF && imgBytes[1] === 0xD8 && imgBytes[2] === 0xFF) {
      return pdfDoc.embedJpg(imgBytes);
    }
    // Fallback try PNG → JPG
    try {
      return await pdfDoc.embedPng(imgBytes);
    } catch {
      return pdfDoc.embedJpg(imgBytes);
    }
  }

  /**
   * @private
   * Hitung geometri box gambar (fit ke max 90x45, aspect-ratio preserved).
   */
  _getFittedImageBox(embedded, width, yPos) {
    const { width: imgW, height: imgH } = embedded.size();
    const imgRatio = imgW / imgH;

    // Box max dimensions
    const maxW = 90;
    const maxH = 45;

    // Scale to fit while preserving aspect ratio
    let drawW, drawH;
    if (imgRatio > maxW / maxH) {
      drawW = maxW;
      drawH = maxW / imgRatio;
    } else {
      drawH = maxH;
      drawW = maxH * imgRatio;
    }

    const boxPad = 5;
    const boxW = drawW + boxPad * 2;
    const boxH = drawH + boxPad * 2;
    const boxX = width - MARGIN - boxW - 5;
    const boxY = yPos - boxH - 10;

    return { drawW, drawH, boxW, boxH, boxX, boxY, boxPad };
  }

  /**
   * @private
   * Gambar label + border box + image preview signature.
   */
  _drawSignaturePreview(page, fonts, embedded, width, yPos) {
    const { drawW, drawH, boxW, boxH, boxX, boxY, boxPad } = this._getFittedImageBox(embedded, width, yPos);

    // Label above
    page.drawText("Signature:", { x: boxX, y: boxY + boxH + 5, size: 7, font: fonts.regular, color: GRAY });
    // Border box
    page.drawRectangle({
      x: boxX, y: boxY, width: boxW, height: boxH,
      borderColor: rgb(0.8, 0.8, 0.8), borderWidth: 0.5,
      color: rgb(1, 1, 1),
    });
    // Image centered in box
    page.drawImage(embedded, { x: boxX + boxPad, y: boxY + boxPad, width: drawW, height: drawH });
  }

  /**
   * @private
   * Orchestrate embed + draw signature preview. Best-effort: kalau image
   * bermasalah, skip preview tanpa menggagalkan audit trail.
   */
  async _tryDrawSignerSignaturePreview(pdfDoc, page, fonts, width, yPos, signer) {
    if (!signer.signatureImageUrl) return;
    try {
      // [BUG-AUDIT-IMG] Hanya parse data URI base64. URL https akan
      // skip preview di sini — pdfService sekarang pre-resolve URL
      // https ke data URI sebelum pass ke generator (lihat
      // _resolvedDataUri di pdfService step 3 → step 4).
      const embedded = await this._embedSignaturePreviewImage(pdfDoc, signer.signatureImageUrl);
      if (embedded) {
        this._drawSignaturePreview(page, fonts, embedded, width, yPos);
      }
    } catch (err) {
      // Skip preview gracefully — log untuk diagnostic, jangan crash
      // generator kalau 1 signer punya image bermasalah.
      if (err?.message && err.message !== "non-data-uri-skip" && err.message !== "invalid-size") {
        logger.warn(`[AuditTrail] Skip preview signature ${signer.email || "unknown"}: ${err.message}`);
      }
    }
  }

  /**
   * @private
   * Gambar metadata signer (role, email, phone, verification, format, id).
   * @returns {number} yPos terbaru.
   */
  _drawSignerIdentity(page, fonts, yPos, signer) {
    yPos -= 15;
    page.drawText("Role: Signatory", { x: MARGIN, y: yPos, size: 9, font: fonts.bold, color: MEDIUM });
    yPos -= 13;
    page.drawText(`Email: ${safePdfText(signer.email)}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });

    // AUDIT-16: Phone number
    if (signer.phoneNumber) {
      yPos -= 13;
      page.drawText(`Phone number: ${safePdfText(signer.phoneNumber)}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
    }

    // AUDIT-15: Verification checks
    yPos -= 13;
    const verification = safePdfText(signer.verificationMethod, "Email, Account Authentication");
    page.drawText(`Verification checks: ${verification}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });

    yPos -= 13;
    const METHOD_LABELS = {
      canvas: "Drawn (Canvas)",
      typed: "Typed (Text)",
      upload: "Uploaded (Image)",
      qrcode: "QR Code",
      initial: "Paraf (Initials)",
      stamp: "Stamp",
      text: "Text Annotation",
      date: "Date Field",
      signature: "Drawn (Canvas)",
    };
    const sigFormat = METHOD_LABELS[signer.method] || "Drawn (Canvas)";
    const pageSuffix = signer.pageNumber ? ` (Page ${signer.pageNumber})` : "";
    page.drawText(`Signature format: ${sigFormat}${pageSuffix}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });

    if (signer.userAgent) {
      yPos -= 13;
      page.drawText(`Device / User-Agent: ${truncate(signer.userAgent, 78)}`, { x: MARGIN, y: yPos, size: 8, font: fonts.regular, color: MEDIUM });
    }

    if (signer.signerId) {
      yPos -= 13;
      page.drawText(`Signer Identifier: ${safePdfText(signer.signerId)}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
    }

    return yPos;
  }

  _drawConsentBox(page, fonts, yPos, width, signer) {
    const consentLines = wrapText(`"${signer.consentText}"`, 90);
    const consentTime = formatDateFullDual(signer.consentTimestamp || signer.signedAt);
    const boxHeight = 26 + consentLines.length * 10;

    yPos -= 10;
    page.drawRectangle({
      x: MARGIN,
      y: yPos - boxHeight,
      width: width - MARGIN * 2,
      height: boxHeight,
      borderColor: rgb(0.84, 0.91, 0.87),
      borderWidth: 0.5,
      color: rgb(0.96, 0.99, 0.97),
    });

    let innerY = yPos - 11;
    page.drawText("Explicit Consent Attestation (PP 71/2019):", {
      x: MARGIN + 8,
      y: innerY,
      size: 7.5,
      font: fonts.bold,
      color: HEADER_COLOR,
    });
    innerY -= 11;

    for (const line of consentLines) {
      page.drawText(line, { x: MARGIN + 8, y: innerY, size: 7.5, font: fonts.regular, color: DARK });
      innerY -= 10;
    }

    page.drawText(`Consented at: ${consentTime}`, {
      x: MARGIN + 8,
      y: innerY,
      size: 7,
      font: fonts.regular,
      color: GRAY,
    });

    return yPos - boxHeight - 4;
  }

  // ─── Page 3: Terms Definitions (AUDIT-18) ─────────────────────────────────

  _drawTermsPage(pdfDoc, page, fonts, yPos, width, data, ctx) {
    page.drawText("Terms Definitions", { x: MARGIN, y: yPos, size: 15, font: fonts.bold, color: DARK });
    yPos -= 8;
    page.drawLine({ start: { x: MARGIN, y: yPos }, end: { x: width - MARGIN, y: yPos }, thickness: 0.5, color: rgb(0.85, 0.85, 0.85) });
    yPos -= 20;

    const terms = [
      ["Audit Trail", "Also referred to as an \"Attestation\", an Audit Trail is a document which details specific information relating to each individual involved in the signing process. This is to be used as a record of legal evidence in any juridical proceeding if required."],
      ["Uncertified Electronic Signature", "Electronic signature under Indonesian Law (UU ITE & PP 71/2019 Art. 60) created without a root Certificate Authority (PSrE). Legal evidentiary strength relies on document integrity hashes, verified signer authentication, explicit consent, IP/device trace, and timestamp records."],
      ["Digital Seal (PKCS#12)", "Cryptographic signature using a WeSign self-signed X.509/P12 certificate (SHA-256/RSA) embedded in the PDF. Standard PDF readers may display 'Unknown Signature' because the certificate is self-signed, while still confirming 'Document modified: No' if unaltered."],
      ["Explicit Consent", "Affirmative electronic declaration recorded with timestamp proving the signer consciously reviewed and agreed to be legally bound by the document content."],
      ["Timestamp (WIB & UTC)", "Signing time recorded simultaneously in Western Indonesian Time (WIB / UTC+7) and Coordinated Universal Time (UTC ISO-8601). Standard PDF signature panels often display UTC time."],
      ["IP Address & User-Agent", "Network address and browser/device fingerprint recorded at the moment of signing to help identify the session and device used."],
      ["Request & Signer Identifier", "Unique UUID references assigned to the signing request and each signatory, used on the WeSign verification portal to validate document authenticity."],
      ["Verification Check", "Authentication guarantees for each signer, including verified email, account session authentication, and Access Code (PIN) protection on public verification."],
      ["Hash (SHA256)", "A cryptographic fingerprint uniquely representing exact file bytes. Any single-byte modification produces a completely different SHA-256 hash and fails verification."],
      ["Participant", "Anyone involved in the signing process. Roles include Proposer (initiator) and Signatory (signer)."],
    ];

    for (const [term, definition] of terms) {
      const lines = wrapText(definition, 95);
      const neededHeight = 16 + lines.length * 10.5 + 8;

      if (yPos - neededHeight < FOOTER_Y + 20) {
        this._drawPageFooter(page, fonts, data?.documentId, width);
        const next = this._newPage(pdfDoc, ctx, fonts);
        page = next.page;
        yPos = next.yPos;
        page.drawText("Terms Definitions (Continued)", { x: MARGIN, y: yPos, size: 12, font: fonts.bold, color: DARK });
        yPos -= 20;
      }

      page.drawText(`${term}:`, { x: MARGIN, y: yPos, size: 9, font: fonts.bold, color: DARK });
      yPos -= 12;

      for (const chunk of lines) {
        page.drawText(chunk, { x: MARGIN + 5, y: yPos, size: 8, font: fonts.regular, color: MEDIUM });
        yPos -= 10.5;
      }
      yPos -= 7;
    }

    this._drawPageFooter(page, fonts, data?.documentId, width);
  }

  // ─── Shared Components ────────────────────────────────────────────────────

  _drawActionTable(page, fonts, yPos, width, actions) {
    const colX = { action: MARGIN + 10, ip: MARGIN + 100, timestamp: MARGIN + 215 };
    const tableWidth = width - MARGIN * 2;

    // Header row
    page.drawRectangle({ x: MARGIN, y: yPos - 14, width: tableWidth, height: 16, color: rgb(0.94, 0.94, 0.94) });
    page.drawText("ACTION", { x: colX.action, y: yPos - 10, size: 8, font: fonts.bold, color: MEDIUM });
    page.drawText("IP ADDRESS", { x: colX.ip, y: yPos - 10, size: 8, font: fonts.bold, color: MEDIUM });
    page.drawText("TIMESTAMP (WIB / UTC)", { x: colX.timestamp, y: yPos - 10, size: 8, font: fonts.bold, color: MEDIUM });
    yPos -= 16;

    // Data rows
    for (const row of actions) {
      yPos -= 16;
      page.drawLine({ start: { x: MARGIN, y: yPos + 12 }, end: { x: MARGIN + tableWidth, y: yPos + 12 }, thickness: 0.3, color: rgb(0.9, 0.9, 0.9) });
      page.drawText(safePdfText(row.action), { x: colX.action, y: yPos, size: 8.5, font: fonts.regular, color: DARK });
      page.drawText(truncate(row.ip, 22), { x: colX.ip, y: yPos, size: 8.5, font: fonts.regular, color: MEDIUM });
      page.drawText(truncate(row.timestamp, 56), { x: colX.timestamp, y: yPos, size: 8, font: fonts.regular, color: MEDIUM });
    }

    return yPos;
  }
}
