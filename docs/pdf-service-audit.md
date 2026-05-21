# Audit PDF Service & Dependency Vulnerabilities

> **Tanggal**: 15 Mei 2026  
> **Scope**: `src/services/pdfService.js`, dependency audit (`npm audit`), library `node-signpdf`  
> **Status**: Analisis selesai — menunggu keputusan migrasi

---

## 1. Analisis `node-signpdf` (DEPRECATED)

### Status Library

| Aspek | Detail |
|-------|--------|
| Package | `node-signpdf@3.0.0` |
| Status | **DEPRECATED** — NPM menampilkan pesan: "Have a look at @signpdf/signpdf instead." |
| Pengganti | `@signpdf/signpdf` + `@signpdf/signer-p12` + `@signpdf/placeholder-plain` |
| Terakhir update | Oktober 2023 (tidak ada maintenance lagi) |
| Risiko | Tidak akan menerima security patch, bug fix, atau kompatibilitas Node.js baru |

### Penggunaan di Kode

```js
// src/services/pdfService.js
import signerPkg from "node-signpdf";
const signer = signerPkg.default;
import { plainAddPlaceholder } from "node-signpdf/dist/helpers/index.js";

// Digunakan di:
// 1. plainAddPlaceholder() — menambah signature placeholder ke PDF
// 2. signer.sign() — menandatangani PDF dengan sertifikat P12
```

### Dampak Jika Tidak Dimigrasi

- **Security**: `node-signpdf` bergantung pada `node-forge` (juga vulnerable — lihat audit di bawah). Tidak ada jaminan patch untuk CVE baru.
- **Compatibility**: Bisa break di Node.js versi mendatang (ESM/CJS issues, native crypto changes).
- **Signature Validity**: Signature yang dihasilkan mungkin tidak comply dengan standar PAdES terbaru.

### Rencana Migrasi ke `@signpdf`

Pengganti resmi sudah modular (monorepo):

| Package Lama | Package Baru | Fungsi |
|-------------|-------------|--------|
| `node-signpdf` (default export) | `@signpdf/signpdf` | Core signing engine |
| `node-signpdf/dist/helpers` → `plainAddPlaceholder` | `@signpdf/placeholder-plain` | Menambah placeholder ke PDF |
| (internal) | `@signpdf/signer-p12` | P12/PFX certificate signer |

**Perubahan kode yang diperlukan:**

```js
// SEBELUM (deprecated)
import signerPkg from "node-signpdf";
const signer = signerPkg.default;
import { plainAddPlaceholder } from "node-signpdf/dist/helpers/index.js";

const pdfWithPlaceholder = plainAddPlaceholder({ pdfBuffer, ... });
const signedPdf = signer.sign(pdfWithPlaceholder, p12Buffer, { passphrase });

// SESUDAH (migrasi ke @signpdf)
import { SignPdf } from "@signpdf/signpdf";
import { P12Signer } from "@signpdf/signer-p12";
import { plainAddPlaceholder } from "@signpdf/placeholder-plain";

const signer = new SignPdf();
const p12Signer = new P12Signer(p12Buffer, { passphrase });
const pdfWithPlaceholder = plainAddPlaceholder({ pdfBuffer, ... });
const signedPdf = await signer.sign(pdfWithPlaceholder, p12Signer);
```

**Effort estimasi**: ~30 menit (API sangat mirip, hanya beda import dan instantiation).

---

## 2. Analisis Kode `pdfService.js`

### Yang Sudah Baik ✅

| # | Aspek | Detail |
|---|-------|--------|
| 1 | Error handling | Setiap tahap (load, embed, sign) di-wrap try/catch dengan error spesifik |
| 2 | Encrypted PDF check | Menolak PDF terenkripsi sebelum proses |
| 3 | Parallel image embedding | `Promise.all` untuk embed signature images |
| 4 | Audit trail page | Halaman terakhir berisi QR code + log penandatangan |
| 5 | Overflow handling | Audit trail auto-paginasi jika banyak signer |
| 6 | Locked stamp annotation | Signature di-embed sebagai locked annotation (tidak bisa diedit di PDF reader) |
| 7 | Certificate flexibility | Support file path ATAU base64 env var |
| 8 | Unique filename | `crypto.randomBytes(16)` untuk nama file signed |

### Masalah & Rekomendasi

#### PDF-1: `node-signpdf` deprecated (TINGGI)

Sudah dibahas di atas. Migrasi ke `@signpdf/signpdf`.

**Status**: `[x]` DONE — Dimigrasi ke `@signpdf/signpdf@3.3.0` + `@signpdf/signer-p12@3.3.0` + `@signpdf/placeholder-plain@3.3.0`

---

#### PDF-2: `node-forge` vulnerable (TINGGI)

`node-signpdf` bergantung pada `node-forge@<=1.3.3` yang punya 7 CVE (ASN.1 unbounded recursion, signature forgery, DoS, dll). Migrasi ke `@signpdf` akan menghilangkan dependency ini karena `@signpdf/signer-p12` menggunakan Node.js native `crypto` module.

**Status**: `[x]` DONE — `node-forge` sudah tidak ada di dependency tree setelah uninstall `node-signpdf`

---

#### PDF-3: Certificate password dari env tanpa validasi (LOW)

```js
const certPassword = process.env.CERT_PASSWORD;
if (!certPassword) throw CommonError.InternalServerError("...");
```

Tidak ada masalah fungsional, tapi `CERT_PASSWORD` di `.env.example` berisi value asli (`rahasia123`). Sebaiknya `.env.example` hanya berisi placeholder.

**Status**: `[ ]` TODO (trivial)

---

#### PDF-4: Signature image tidak divalidasi (MEDIUM)

```js
const base64Data = sig.signatureImageUrl.replace(/^data:image\/png;base64,/, "");
const imageBytes = Buffer.from(base64Data, "base64");
const embeddedImage = await pdfDoc.embedPng(imageBytes);
```

Tidak ada validasi:
- Apakah base64 valid (bisa crash `embedPng` dengan error tidak jelas)
- Apakah ukuran image wajar (attacker bisa kirim image 100MB base64)
- Apakah benar PNG (bukan file lain yang di-rename)

**Rekomendasi**: Tambah validasi size (max 500KB decoded) dan wrap `embedPng` dengan try/catch yang lebih spesifik.

**Status**: `[x]` DONE — Validasi max 512KB + PNG magic bytes check + try/catch per image

---

#### PDF-5: `useObjectStreams: false` hardcoded (INFO)

```js
const pdfVisualBytes = await pdfDoc.save({ 
  useObjectStreams: false, // node-signpdf butuh xref standar
});
```

Ini benar dan diperlukan untuk signing. Setelah migrasi ke `@signpdf`, cek apakah masih diperlukan (kemungkinan ya).

**Status**: Tidak perlu action

---

## 3. npm audit — Vulnerability Summary

Hasil `npm audit --omit=dev` (production dependencies only):

| Severity | Count | Package | Masalah Utama |
|----------|-------|---------|---------------|
| 🔴 HIGH | 14 | Lihat detail | Prototype pollution, DoS, SSRF, signature forgery |
| 🟡 MODERATE | 7 | Lihat detail | ReDoS, header leak, DoS |

### Detail Vulnerabilities (Production)

| Package | Severity | CVE/Issue | Fix |
|---------|----------|-----------|-----|
| **axios** (1.x) | HIGH | SSRF, prototype pollution, header injection, DoS (12 CVE!) | `npm audit fix` → update ke 1.15.2+ |
| **node-forge** (<=1.3.3) | HIGH | ASN.1 recursion, signature forgery, DoS (7 CVE) | Migrasi ke `@signpdf` (hapus dependency) |
| **lodash** (<=4.17.23) | HIGH | Prototype pollution, code injection | `npm audit fix` atau ganti dengan native JS |
| **multer** (<=2.1.0) | HIGH | DoS via resource exhaustion, uncontrolled recursion | `npm audit fix` → update |
| **socket.io-parser** (4.x) | HIGH | Unbounded binary attachments | `npm audit fix` → update socket.io |
| **tar** (<=7.5.10) | HIGH | Path traversal, symlink poisoning | `npm audit fix` |
| **validator** (<=13.15.20) | HIGH | URL validation bypass | `npm audit fix` → update express-validator |
| **defu** (<=6.1.4) | HIGH | Prototype pollution | `npm audit fix` |
| **path-to-regexp** (8.x) | HIGH | ReDoS | `npm audit fix` → update express |
| **minimatch** (<=3.1.3) | HIGH | ReDoS | Update swagger-jsdoc / rimraf |
| **body-parser** (2.2.0) | MODERATE | DoS via url encoding | `npm audit fix` |
| **brace-expansion** (<1.1.13) | MODERATE | Process hang | `npm audit fix` |
| **follow-redirects** (<=1.15.11) | MODERATE | Auth header leak | `npm audit fix` |
| **ip-address** (<=10.1.0) | MODERATE | XSS | `npm audit fix` |
| **qs** (<=6.14.1) | MODERATE | DoS via memory exhaustion | `npm audit fix` |

### Rekomendasi Fix

```bash
# Step 1: Auto-fix yang aman (non-breaking)
npm audit fix

# Step 2: Jika masih ada, cek breaking changes
npm audit fix --force  # ⚠️ Hati-hati, bisa upgrade major version

# Step 3: Manual fix untuk yang tidak bisa auto-fix
# - axios: npm install axios@latest
# - lodash: ganti dengan native JS (Object.merge, Array methods)
# - node-forge: migrasi node-signpdf → @signpdf (hapus dependency)
```

---

## 4. Prioritas Eksekusi

```
┌────────┬──────────────────────────────────────────────────────┬──────────┐
│ Priority│ Item                                                 │ Effort   │
├────────┼──────────────────────────────────────────────────────┼──────────┤
│ 🔴 P0  │ npm audit fix (auto-fix safe vulnerabilities)        │ 5 min    │
│ 🔴 P0  │ Update axios ke latest                               │ 5 min    │
│ 🟠 P1  │ PDF-1: Migrasi node-signpdf → @signpdf              │ 30 min   │
│ 🟠 P1  │ PDF-2: node-forge otomatis hilang setelah migrasi    │ 0 min    │
│ 🟡 P2  │ PDF-4: Validasi signature image (size + format)      │ 15 min   │
│ 🟡 P2  │ Update socket.io + express-validator                 │ 10 min   │
│ 🟢 P3  │ PDF-3: Bersihkan .env.example dari value asli        │ 2 min    │
│ 🟢 P3  │ Ganti lodash dengan native JS (jika memungkinkan)    │ 30 min   │
├────────┼──────────────────────────────────────────────────────┼──────────┤
│        │ TOTAL ESTIMASI                                       │ ~1.5 jam │
└────────┴──────────────────────────────────────────────────────┴──────────┘
```

---

## 5. Catatan Tambahan

### Library PDF yang digunakan (sehat):
- **pdf-lib** (1.17.1) — Tidak ada CVE, aktif maintained, standar industri untuk manipulasi PDF di Node.js ✅
- **qrcode** (1.5.4) — Tidak ada CVE ✅
- **pdfjs-dist** (4.6.82) — Untuk validasi/parsing PDF, maintained oleh Mozilla ✅

### Hal yang TIDAK ditemukan (positif):
- ❌ Tidak ada temporary file yang tidak di-cleanup (semua in-memory buffer)
- ❌ Tidak ada path traversal vulnerability di `signedPath` (pakai `crypto.randomBytes`)
- ❌ Tidak ada race condition di signing flow (sequential per document)
- ❌ Tidak ada hardcoded certificate di source code (dari env/file)
