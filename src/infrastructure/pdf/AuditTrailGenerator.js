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

import pkg from "pdf-lib";
const { PDFDocument, rgb, StandardFonts } = pkg;
import QRCode from "qrcode";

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

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatDate(date) {
  if (!date) return "Waktu tidak tercatat";
  return new Date(date).toLocaleString(LOCALE, {
    ...TZ_OPTIONS,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }) + " (WIB)";
}

function truncate(str, max = 70) {
  if (!str) return "-";
  return str.length > max ? str.substring(0, max) + "..." : str;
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
    let { page, yPos } = this._newPage(pdfDoc, ctx, fonts, data);
    yPos = this._drawDocumentEvidence(page, fonts, yPos, ctx.width, data);
    yPos = this._drawHashSection(page, fonts, yPos, ctx.width, data);
    yPos = await this._drawQrSection(pdfDoc, page, fonts, yPos, ctx.width, data);
    this._drawPageFooter(page, fonts, data.documentId, ctx.width);

    // ═══ PAGE 2: Participants ═══
    ({ page, yPos } = this._newPage(pdfDoc, ctx, fonts, data));
    yPos = await this._drawParticipantsPage(pdfDoc, page, fonts, yPos, ctx.width, data, ctx);

    // ═══ PAGE 3: Terms Definitions ═══
    ({ page, yPos } = this._newPage(pdfDoc, ctx, fonts, data));
    this._drawTermsPage(page, fonts, yPos, ctx.width);
    this._drawPageFooter(page, fonts, data.documentId, ctx.width);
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

  _newPage(pdfDoc, ctx, fonts, data) {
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
    const leftX = MARGIN + 10;
    const rightX = width / 2 + 10;
    const lineH = 15;

    const leftItems = [
      ["Proposer Name:", data.proposerName],
      ["Proposer Email:", data.proposerEmail],
      ["Created on:", formatDate(data.createdAt)],
      ["Completed on:", formatDate(data.completedAt)],
      ["IP Address:", data.ipAddress || "-"],
      ["Request Identifier:", truncate(data.requestId, 36)],
    ];

    const rightItems = [
      ["Digital Signature:", "Yes (P12 Certificate)"],
      ["Number of Signers:", String(data.signers?.length || 0)],
      ["Document:", truncate(data.documentTitle, 35)],
      ["Pages:", `${data.pageCount} pages`],
    ];

    // Draw border box
    const boxHeight = Math.max(leftItems.length, rightItems.length) * lineH + 20;
    page.drawRectangle({ x: MARGIN, y: yPos - boxHeight, width: width - MARGIN * 2, height: boxHeight, borderColor: rgb(0.88, 0.88, 0.88), borderWidth: 0.5, color: rgb(0.98, 0.98, 0.98) });

    yPos -= 15;
    const maxRows = Math.max(leftItems.length, rightItems.length);
    for (let i = 0; i < maxRows; i++) {
      if (leftItems[i]) {
        page.drawText(leftItems[i][0], { x: leftX, y: yPos, size: 9, font: fonts.bold, color: DARK });
        page.drawText(leftItems[i][1] || "-", { x: leftX + 105, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
      }
      if (rightItems[i]) {
        page.drawText(rightItems[i][0], { x: rightX, y: yPos, size: 9, font: fonts.bold, color: DARK });
        page.drawText(rightItems[i][1] || "-", { x: rightX + 115, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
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
      console.error("[AuditTrail] Gagal render QR:", err.message);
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
    checkOverflow(90);
    page.drawText(data.proposerName, { x: MARGIN, y: yPos, size: 12, font: fonts.bold, color: DARK });
    yPos -= 15;
    page.drawText("Role: Proposer", { x: MARGIN, y: yPos, size: 9, font: fonts.bold, color: MEDIUM });
    yPos -= 13;
    page.drawText(`Email: ${data.proposerEmail}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
    yPos -= 13;
    page.drawText("Verification checks: Email, Account Authentication", { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
    yPos -= 20;
    yPos = this._drawActionTable(page, fonts, yPos, width, [
      { action: "Created", ip: data.ipAddress || "-", timestamp: formatDate(data.createdAt) },
    ]);
    yPos -= 35;

    // ── Each Signer ──
    for (const signer of (data.signers || [])) {
      checkOverflow(140);

      // Signer name + signature preview (AUDIT-17)
      page.drawText(signer.name || "Unknown Signer", { x: MARGIN, y: yPos, size: 12, font: fonts.bold, color: DARK });

      // Signature preview image (AUDIT-17) — right-aligned, aspect-ratio preserved
      await this._tryDrawSignerSignaturePreview(pdfDoc, page, fonts, width, yPos, signer);

      yPos = this._drawSignerIdentity(page, fonts, yPos, signer);

      yPos -= 20;
      yPos = this._drawActionTable(page, fonts, yPos, width, [
        { action: "Signed", ip: signer.ipAddress || "-", timestamp: formatDate(signer.signedAt || signer.createdAt) },
      ]);
      yPos -= 35;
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
        console.warn(`[AuditTrail] Skip preview signature ${signer.email || "unknown"}: ${err.message}`);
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
    page.drawText(`Email: ${signer.email || "-"}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });

    // AUDIT-16: Phone number
    if (signer.phoneNumber) {
      yPos -= 13;
      page.drawText(`Phone number: ${signer.phoneNumber}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
    }

    // AUDIT-15: Verification checks
    yPos -= 13;
    const verification = signer.verificationMethod || "Email, Account Authentication";
    page.drawText(`Verification checks: ${verification}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });

    yPos -= 13;
    const METHOD_LABELS = {
      canvas: 'Drawn (Canvas)',
      typed: 'Typed (Text)',
      upload: 'Uploaded (Image)',
      qrcode: 'QR Code',
      initial: 'Paraf (Initials)',
      stamp: 'Stamp',
      text: 'Text Annotation',
      date: 'Date Field',
      signature: 'Drawn (Canvas)',
    };
    const sigFormat = METHOD_LABELS[signer.method] || "Drawn (Canvas)";
    page.drawText(`Signature format: ${sigFormat}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });

    if (signer.signerId) {
      yPos -= 13;
      page.drawText(`Signer Identifier: ${signer.signerId}`, { x: MARGIN, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
    }

    return yPos;
  }

  // ─── Page 3: Terms Definitions (AUDIT-18) ─────────────────────────────────

  _drawTermsPage(page, fonts, yPos, width) {
    page.drawText("Terms Definitions", { x: MARGIN, y: yPos, size: 15, font: fonts.bold, color: DARK });
    yPos -= 8;
    page.drawLine({ start: { x: MARGIN, y: yPos }, end: { x: width - MARGIN, y: yPos }, thickness: 0.5, color: rgb(0.85, 0.85, 0.85) });
    yPos -= 20;

    const terms = [
      ["Audit Trail", "Also referred to as an \"Attestation\", an Audit Trail is a document which details specific information relating to each individual involved in the signing process. This is to be used as a record of legal evidence in any juridical proceeding if required."],
      ["Request", "The process of preparing a document to be signed by one or more people."],
      ["Proposer", "The person (Name and email address) who prepared the document and initiated the signature request."],
      ["IP Address", "A unique address that identifies a device on the internet or a local network and can provide more information as to the whereabouts of the signer."],
      ["Request Identifier", "The unique reference number of the signed document. With this ID, one can search for the document on the verification page and validate its authenticity."],
      ["Signer Identifier", "The unique identifier (UUID) of the individual who has signed the document, linked only to the signature in the document being referenced."],
      ["Digital Signature", "An additional layer of authenticity which adds a cryptographic certificate (P12/PKCS#12) to the signed document. The signature validity is revoked if the document is tampered with after signing."],
      ["Verification Check", "Additional guarantees of integrity for each signer. These may include: Email (validated via unique login link), Account Authentication (user must be logged in), or Access Code (PIN required to verify)."],
      ["Signature Format", "The visual style of signature used on the document. It can be hand-drawn ('Canvas') or system-generated ('QR Code')."],
      ["Hash (SHA256)", "A combination of letters and numbers generated by a cryptographic algorithm to establish a unique value depending on the file contents. SHA256 is the algorithm used. Any modification to the file will produce a completely different hash."],
      ["Participant", "Anyone involved in the signing process. Roles include: Proposer (initiator) and Signatory (person required to sign)."],
    ];

    for (const [term, definition] of terms) {
      if (yPos < 60) break; // Safety: don't overflow past footer

      page.drawText(`${term}:`, { x: MARGIN, y: yPos, size: 9, font: fonts.bold, color: DARK });
      yPos -= 12;

      // Word-wrap definition (max ~90 chars per line)
      const maxChars = 95;
      let remaining = definition;
      while (remaining.length > 0) {
        const line = remaining.substring(0, maxChars);
        const lastSpace = line.length === remaining.length ? line.length : line.lastIndexOf(" ");
        const chunk = lastSpace > 0 ? remaining.substring(0, lastSpace) : line;
        page.drawText(chunk, { x: MARGIN + 5, y: yPos, size: 8, font: fonts.regular, color: MEDIUM });
        remaining = remaining.substring(chunk.length).trimStart();
        yPos -= 11;
      }
      yPos -= 8;
    }
  }

  // ─── Shared Components ────────────────────────────────────────────────────

  _drawActionTable(page, fonts, yPos, width, actions) {
    const colX = { action: MARGIN + 10, ip: MARGIN + 130, timestamp: MARGIN + 280 };
    const tableWidth = width - MARGIN * 2;

    // Header row
    page.drawRectangle({ x: MARGIN, y: yPos - 14, width: tableWidth, height: 16, color: rgb(0.94, 0.94, 0.94) });
    page.drawText("ACTION", { x: colX.action, y: yPos - 10, size: 8, font: fonts.bold, color: MEDIUM });
    page.drawText("IP", { x: colX.ip, y: yPos - 10, size: 8, font: fonts.bold, color: MEDIUM });
    page.drawText("TIMESTAMP", { x: colX.timestamp, y: yPos - 10, size: 8, font: fonts.bold, color: MEDIUM });
    yPos -= 16;

    // Data rows
    for (const row of actions) {
      yPos -= 16;
      page.drawLine({ start: { x: MARGIN, y: yPos + 12 }, end: { x: MARGIN + tableWidth, y: yPos + 12 }, thickness: 0.3, color: rgb(0.9, 0.9, 0.9) });
      page.drawText(row.action, { x: colX.action, y: yPos, size: 9, font: fonts.regular, color: DARK });
      page.drawText(row.ip, { x: colX.ip, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
      page.drawText(row.timestamp, { x: colX.timestamp, y: yPos, size: 9, font: fonts.regular, color: MEDIUM });
    }

    return yPos;
  }
}
