# 📕 Dokumentasi Perbaikan Modul Documents — Clean Code Edition

> **Versi:** 2.0
> **Tanggal:** 2026
> **Ruang lingkup:** `src/application/documents/*`
> **Arsitektur:** Clean Architecture (Onion/Layered) — sesuai dokumen `Struktur Folder & Arsitektur Backend-DigiSign`
> **Tujuan:** Menyelesaikan 17 temuan analisis **sekaligus** menerapkan prinsip Clean Code yang konsisten dengan arsitektur proyek.

---

## 📑 Daftar Isi

1. [Prinsip Clean Code yang Dipakai](#1-prinsip-clean-code-yang-dipakai)
2. [Peta Layer & Tanggung Jawab Modul Documents](#2-peta-layer--tanggung-jawab-modul-documents)
3. [Matriks Temuan & Prioritas](#3-matriks-temuan--prioritas)
4. [Detail Perbaikan per Issue](#4-detail-perbaikan-per-issue)
5. [Penambahan Folder & File Baru](#5-penambahan-folder--file-baru)
6. [Rencana Kerja & Timeline](#6-rencana-kerja--timeline)
7. [Checklist Uji](#7-checklist-uji)
8. [Definition of Done](#8-definition-of-done)

---

## 1. Prinsip Clean Code yang Dipakai

Perbaikan ini mengacu pada prinsip berikut agar konsisten dengan arsitektur Clean Architecture proyek:

| Prinsip                         | Penerapan di Modul Documents                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| **Single Responsibility (SRP)** | Satu use case = satu tanggung jawab. Method ≤ 50 baris.                                     |
| **Open/Closed (OCP)**           | Ekstensi via dependency injection, bukan modifikasi langsung.                               |
| **Liskov Substitution (LSP)**   | Repository interface tetap dipatuhi.                                                        |
| **Interface Segregation (ISP)** | Use case hanya menerima dependency yang dipakai.                                            |
| **Dependency Inversion (DIP)**  | Use case bergantung pada abstraksi repository, bukan Prisma.                                |
| **DRY**                         | Cache key, hash, validator, mapper dipusatkan di util.                                      |
| **KISS**                        | Guard clause, hindari fallback berlapis, hindari `...args`.                                 |
| **YAGNI**                       | Tidak menambah abstraksi yang belum perlu.                                                  |
| **Meaningful Names**            | `_shouldEnqueueJob` → `shouldEnqueueJob`; hindari nama teknis seperti `ctx`.                |
| **Fail Fast**                   | Validasi input di awal method, bukan di tengah.                                             |
| **Separation of Concerns**      | Domain policy di `domain/`, side effect di `infrastructure/`, orkestrasi di `application/`. |
| **No Side Effect Leakage**      | Audit, cache, realtime emit = best-effort, tidak menggagalkan transaksi utama.              |
| **Idempotency & Atomicity**     | Transaksi DB untuk multi-write; cleanup eksplisit untuk file orphan.                        |

---

## 2. Peta Layer & Tanggung Jawab Modul Documents

Sesuai dokumen arsitektur, modul Documents tersebar di beberapa layer:

```
src/
├── application/documents/         ← use case (orkestrasi)  ★ fokus perbaikan
│   ├── DocumentUseCases.js
│   ├── DocumentUploadUseCases.js
│   ├── DocumentQueryUseCases.js
│   ├── DocumentMetadataUseCases.js
│   ├── DocumentVersionUseCases.js
│   ├── DocumentTrashUseCases.js
│   ├── DocumentFileUrlUseCases.js
│   ├── DocumentSignatureUseCases.js
│   └── DocumentSignatureJobUseCases.js
│
├── domain/                        ← business rules murni
│   ├── DocumentAccessGuard.js
│   └── SignatureValidator.js
│
├── repository/                    ← data access (interface + prisma)
│   ├── interface/PrismaDocumentRepository.js (kontrak)
│   └── prisma/PrismaDocumentRepository.js
│
├── infrastructure/                ← adapter eksternal
│   ├── storage/StorageCleaner.js
│   ├── pdf/AuditTrailUploader.js
│   └── upload/FileUploadPipeline.js
│
├── lib/                           ← library teknis
│   ├── cache.js
│   ├── queue.js
│   └── idempotency.js
│
├── config/                        ← konstanta
│   ├── constants.js
│   └── signingJobConfig.js
│
├── errors/                        ← error class
│   ├── CommonError.js
│   └── DocumentError.js
│
└── utils/                         ← helper murni
    ├── fileUtils.js
    ├── urlHelper.js
    └── logger.js
```

**Aturan dependensi (Onion):**
- `application/` boleh bergantung pada `domain/`, `repository/interface`, `infrastructure/`, `lib/`, `errors/`, `utils/`, `config/`.
- `application/` **tidak boleh** bergantung langsung ke Prisma, Express, atau B2 SDK.
- `domain/` **tidak boleh** bergantung pada layer lain (pure).
- `repository/interface` mendefinisikan kontrak; implementasi Prisma di `repository/prisma/`.

---

## 3. Matriks Temuan & Prioritas

| ID   | Temuan                                            | Lokasi                                                  | Kategori        | Prioritas | Estimasi  |
| ---- | ------------------------------------------------- | ------------------------------------------------------- | --------------- | --------- | --------- |
| D-01 | Path traversal via `filePath`                     | `DocumentUploadUseCases.confirmDirectUpload`            | Security        | 🔴 P0      | 0.5 hari  |
| D-02 | File dihapus sebelum DB delete                    | `DocumentVersionUseCases.deleteVersion`                 | Data loss       | 🔴 P0      | 0.5 hari  |
| D-03 | Orphan signature saat enqueue throw               | `DocumentSignatureUseCases.addPersonalSignature`        | Data integrity  | 🔴 P0      | 0.5 hari  |
| D-04 | Orphan signature + orphan file setelah PDF sukses | `DocumentSignatureUseCases._executePersonalSigningSync` | Data integrity  | 🔴 P0      | 1 hari    |
| D-05 | Dua DB write tidak atomik                         | `DocumentSignatureUseCases`                             | Data integrity  | 🔴 P0      | 1 hari    |
| D-06 | Perbandingan ID tanpa `String()`                  | `DocumentFileUrlUseCases`, `DocumentVersionUseCases`    | Bug intermiten  | 🟠 P1      | 0.5 hari  |
| D-07 | Asumsi `document.currentVersion` ada              | `DocumentFileUrlUseCases`                               | Bug potensial   | 🟠 P1      | 0.5 hari  |
| D-08 | ETag vs SHA256 sebagai hash                       | `DocumentUploadUseCases.confirmDirectUpload`            | Dedup gagal     | 🟠 P1      | 0.5 hari  |
| D-09 | `createdSignatures[index]` urutan tidak dijamin   | `DocumentSignatureUseCases`                             | Bug potensial   | 🟠 P1      | 0.5 hari  |
| D-10 | Dead code fallback ownership                      | `DocumentMetadataUseCases`                              | Clean code      | 🟡 P2      | 0.25 hari |
| D-11 | `_shouldEnqueueJob` melanggar enkapsulasi         | `DocumentSignatureJobUseCases`                          | Clean code      | 🟡 P2      | 0.25 hari |
| D-12 | Cache pattern duplikat                            | `DocumentSignatureUseCases`                             | DRY             | 🟡 P2      | 0.25 hari |
| D-13 | `title.trim()` tidak konsisten                    | `DocumentUploadUseCases`                                | Konsistensi     | 🟡 P2      | 0.25 hari |
| D-14 | `AuditTrailUploader` di-`new` di method           | `DocumentSignatureUseCases`                             | DIP             | 🟡 P2      | 0.25 hari |
| D-15 | Fire-and-forget cleanup (serverless)              | `DocumentUseCases`                                      | Reliability     | 🟡 P2      | 1 hari    |
| D-16 | `consentTimestamp` ≠ `signedAt`                   | `DocumentSignatureUseCases`                             | Semantik        | 🟢 P3      | 0.25 hari |
| D-17 | `...args` di facade                               | `DocumentUseCases`                                      | Maintainability | 🟢 P3      | 0.5 hari  |

---

## 4. Detail Perbaikan per Issue

### 🔴 D-01 — Path Traversal di `confirmDirectUpload`

**File:** `src/application/documents/DocumentUploadUseCases.js`
**Prinsip Clean Code:** Fail Fast, Defense in Depth.

**Masalah:**
```js
if (!filePath.startsWith(`documents/${userId}/`)) { ... }
```
String `documents/{userId}/../../other-user/file.pdf` lolos pengecekan.

**Perbaikan:** Pindahkan validasi path ke utility murni di `src/utils/fileUtils.js`.

```js
// src/utils/fileUtils.js
import path from "path";

export const assertSafeUserDocumentPath = (filePath, userId) => {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw CommonError.BadRequest("Field 'filePath' wajib diisi.");
  }

  const safeRoot = `documents/${userId}/`;
  const normalized = path.posix.normalize(filePath);

  const isInvalid =
    filePath.includes("..") ||
    filePath.includes("\\") ||
    !normalized.startsWith(safeRoot) ||
    normalized.includes("..");

  if (isInvalid) {
    throw CommonError.Forbidden("Akses path dokumen tidak valid.");
  }
};
```

Pemakaian:
```js
import { assertSafeUserDocumentPath } from "../../utils/fileUtils.js";

async confirmDirectUpload(userId, { filePath, title, type: manualType, hash = null }) {
  assertSafeUserDocumentPath(filePath, userId);
  // ...
}
```

**Kriteria Selesai:**
- [ ] Unit test `..`, `\\`, `/etc/passwd` → 403
- [ ] Unit test path valid → 200

---

### 🔴 D-02 — Urutan File Delete vs DB Delete di `deleteVersion`

**File:** `src/application/documents/DocumentVersionUseCases.js`
**Prinsip Clean Code:** Consistency, Fail Safe.

**Masalah:** File dihapus sebelum DB delete.

**Perbaikan:**

```js
async deleteVersion(documentId, versionId, userId, req = null) {
  const document = await this.getDocumentById(documentId, userId);
  await this._assertCanDeleteVersion(document, versionId);

  // 1. Commit DB dulu
  await this.versionRepository.deleteById(versionId);

  // 2. Cleanup file via background (bukan blocking)
  if (version.url) {
    this._cleanupUploadedFilesInBackground(
      [version.url],
      `deleteVersion:${versionId}`
    );
  }

  // 3. Best-effort audit
  await this._safeAudit(
    "DELETE_VERSION",
    userId,
    documentId,
    `Menghapus versi ${versionId} dari dokumen "${document.title}".`,
    req
  );

  return { message: "Versi dokumen berhasil dihapus." };
}
```

**Kriteria Selesai:**
- [ ] Simulasi `deleteById` throw → file tetap ada
- [ ] Simulasi sukses → file terhapus di background

---

### 🔴 D-03 — Cleanup Signature Saat Enqueue Throw

**File:** `src/application/documents/DocumentSignatureUseCases.js`
**Prinsip Clean Code:** Resource Safety, Consistent Cleanup.

**Perbaikan:**

```js
if (wantsJob) {
  try {
    const jobResp = await this.jobUseCases.enqueuePersonalSigningJob({
      userId, document, documentVersion, signaturesForPdf,
      firstSignatureId, verificationUrl, options,
      idempotencyKey: extras.idempotencyKey || null,
    });
    if (jobResp.reused) {
      await this.jobUseCases.cleanupPersonalSignatureRowsAfterJobRace(createdSignatures);
    }
    return jobResp;
  } catch (err) {
    await this.jobUseCases.cleanupPersonalSignatureRowsAfterJobRace(createdSignatures);
    throw err;
  }
}
```

**Kriteria Selesai:**
- [ ] Enqueue throw → signature terhapus
- [ ] Enqueue reused → signature terhapus
- [ ] Enqueue sukses → signature tersimpan

---

### 🔴 D-04 & 🔴 D-05 — Orphan + Non-Atomik di `_executePersonalSigningSync`

**File:** `src/application/documents/DocumentSignatureUseCases.js`
**Prinsip Clean Code:** SRP, Atomicity, Compensation, Best-Effort Side Effect.

Pecah method menjadi langkah-langkah kecil, dan bungkus setiap langkah dengan kompensasi eksplisit.

```js
async _executePersonalSigningSync({
  userId,
  documentVersionId,
  documentVersion,
  signaturesForPdf,
  firstSignatureId,
  createdSignatures,
  verificationUrl,
  options,
  req,
}) {
  let pdfResult;
  try {
    pdfResult = await this._generateSignedPdf({
      documentVersionId, signaturesForPdf, verificationUrl, options,
    });
  } catch (err) {
    await this._rollbackSignatures(createdSignatures, "pdf_generate");
    throw err;
  }

  const { signedFileBuffer, publicUrl, accessCode, auditTrailBuffer } = pdfResult;
  const now = new Date();

  try {
    const signedFileHash = this.hasher.sha256Hex(signedFileBuffer);
    const auditTrailUrl = await this.auditTrailUploader.upload(userId, auditTrailBuffer);

    if (accessCode) {
      await this.signatureRepository.update(firstSignatureId, { accessCode });
    }

    const { newVersion } = await this._persistSignedVersionAtomically({
      documentVersion,
      userId,
      publicUrl,
      signedFileHash,
      auditTrailUrl,
    });

    await this._bestEffortAudit(
      "SIGN_DOCUMENT_PERSONAL", userId, documentVersion.documentId, req
    );
    await this._bestEffortInvalidateDocsList(userId);

    return {
      versionId: newVersion.id,
      url: publicUrl,
      accessCode,
      auditTrailUrl,
      mode: "sync",
    };
  } catch (err) {
    await this._rollbackSignatures(createdSignatures, "post_pdf");
    if (publicUrl) {
      this._cleanupUploadedFilesInBackground(
        [publicUrl],
        `personal_sign_rollback:${documentVersionId}`
      );
    }
    throw err;
  }
}

async _persistSignedVersionAtomically({
  documentVersion, userId, publicUrl, signedFileHash, auditTrailUrl,
}) {
  return this.documentRepository.withTransaction(async (tx) => {
    const newVersion = await this.versionRepository.create(
      {
        documentId: documentVersion.documentId,
        userId,
        url: publicUrl,
        hash: signedFileHash,
        signedFileHash,
        auditTrailUrl,
      },
      { transaction: tx }
    );

    await this.documentRepository.update(
      documentVersion.documentId,
      {
        currentVersionId: newVersion.id,
        status: DocumentStatus.COMPLETED,
        signedFileUrl: publicUrl,
      },
      { transaction: tx }
    );

    return { newVersion };
  });
}

async _rollbackSignatures(createdSignatures, tag) {
  try {
    const ids = createdSignatures.map((s) => s.id);
    await this.signatureRepository.deleteManyByIds(ids);
  } catch (cleanupErr) {
    logger.warn(
      `[DocumentSignatureUseCases] rollback signature gagal [${tag}]: ${cleanupErr.message}`
    );
  }
}
```

**Kriteria Selesai:**
- [ ] Test setiap step throw → state ter-rollback
- [ ] Test sukses → semua record & file konsisten

---

### 🟠 D-06 — Perbandingan ID Tanpa `String()`

**File:** `src/application/documents/DocumentFileUrlUseCases.js`, `DocumentVersionUseCases.js`
**Prinsip Clean Code:** DRY, Explicit.

**Perbaikan:** Buat helper murni di `src/utils/idUtils.js`.

```js
// src/utils/idUtils.js
export const isSameId = (a, b) =>
  a !== null && a !== undefined &&
  b !== null && b !== undefined &&
  String(a) === String(b);
```

Pemakaian:
```js
if (!version || !isSameId(version.documentId, documentId)) {
  throw DocumentError.InvalidVersion(versionId, documentId);
}
```

---

### 🟠 D-07 — Asumsi `document.currentVersion`

**File:** `src/application/documents/DocumentFileUrlUseCases.js`
**Prinsip Clean Code:** Single Source of Truth, KISS.

**Perbaikan:** Selalu resolve versi via satu helper.

```js
async _resolveCurrentVersion(document) {
  if (!document.currentVersionId) {
    throw CommonError.BadRequest("Dokumen tidak memiliki versi aktif.");
  }
  const version = await this.versionRepository.findMetadataById(document.currentVersionId);
  if (!version) {
    throw DocumentError.InvalidVersion(document.currentVersionId, document.id);
  }
  return version;
}
```

Gunakan di `getDocumentFileUrl`, `getDocumentFilePath`, dan `getAuditTrailUrl`.

---

### 🟠 D-08 — ETag vs SHA256 sebagai Hash

**File:** `src/application/documents/DocumentUploadUseCases.js`
**Prinsip Clean Code:** Explicit Contract, No Silent Fallback.

**Perbaikan:** Wajibkan `hash` dari frontend.

```js
if (!hash || typeof hash !== "string" || hash.length === 0) {
  throw CommonError.BadRequest(
    "Field 'hash' wajib diisi untuk verifikasi integritas file."
  );
}

const existingVersion = await this.versionRepository.findByUserAndHash(userId, hash);
if (existingVersion) {
  await this._safeDeleteUploadedFile(filePath);
  throw DocumentError.AlreadyExists();
}
```

---

### 🟠 D-09 — Urutan `createdSignatures` Tidak Dijamin

**File:** `src/application/documents/DocumentSignatureUseCases.js`
**Prinsip Clean Code:** No Implicit Assumption, Explicit Mapping.

**Perbaikan:** Buat mapper murni di `src/utils/signatureMapper.js`.

```js
// src/utils/signatureMapper.js
const signatureKey = (sig) =>
  [
    sig.pageNumber ?? "",
    sig.positionX ?? "",
    sig.positionY ?? "",
    sig.signatureImageUrl ?? "",
  ].join("|");

export const mapCreatedSignaturesForPdf = (
  inputSignatures,
  createdSignatures,
  { user, auditData, now }
) => {
  const byKey = new Map(createdSignatures.map((row) => [signatureKey(row), row]));

  return inputSignatures.map((sig) => {
    const row = byKey.get(signatureKey(sig));
    if (!row) {
      throw CommonError.InternalServerError(
        "Signature row tidak ditemukan setelah createMany."
      );
    }
    return {
      ...sig,
      id: row.id,
      signerName: user.name,
      signerEmail: user.email,
      ipAddress: auditData.ipAddress,
      signedAt: now,
    };
  });
};
```

---

### 🟡 D-10 — Dead Code Fallback Ownership

**File:** `src/application/documents/DocumentMetadataUseCases.js`
**Prinsip Clean Code:** KISS, Single Source of Truth.

**Perbaikan:** Satu jalur saja via `accessGuard`.

```js
async updateDocument(documentId, userId, updates) {
  const document = await this.getDocumentById(documentId, userId);

  this.accessGuard.verifyOwnership(
    document,
    userId,
    "Hanya pemilik dokumen yang dapat melakukan aksi ini."
  );

  // ...
}
```

---

### 🟡 D-11 — Enkapsulasi `_shouldEnqueueJob`

**File:** `src/application/documents/DocumentSignatureJobUseCases.js`
**Prinsip Clean Code:** Meaningful Names, Encapsulation.

**Perbaikan:**

```js
shouldEnqueueJob() {
  return Boolean(this.signingJobService) && isSigningJobEnabled();
}
```

Update pemanggil di `DocumentSignatureUseCases.js`.

---

### 🟡 D-12 — Duplikasi Cache Pattern

**File:** `DocumentUseCases.js`, `DocumentSignatureUseCases.js`, `DocumentQueryUseCases.js`
**Prinsip Clean Code:** DRY.

**Perbaikan:** Buat util `src/utils/cacheKeys.js`.

```js
// src/utils/cacheKeys.js
import crypto from "crypto";

const hashFilters = (filters) =>
  crypto.createHash("sha256")
    .update(JSON.stringify(filters))
    .digest("hex")
    .slice(0, 8);

export const docsListCacheKey = (userId, page, limit, filters) =>
  `docs:list:${userId}:p${page}:l${limit}:f${hashFilters(filters)}`;

export const docsListInvalidationPattern = (userId) =>
  `docs:list:${userId}:*`;
```

---

### 🟡 D-13 — Konsistensi `title.trim()`

**File:** `src/application/documents/DocumentUploadUseCases.js`
**Prinsip Clean Code:** Single Responsibility, DRY.

**Perbaikan:** Buat util `src/utils/documentHelpers.js`.

```js
// src/utils/documentHelpers.js
import CommonError from "../errors/CommonError.js";

export const normalizeDocumentTitle = (title) => {
  if (!title || typeof title !== "string") {
    throw CommonError.BadRequest("Judul dokumen wajib diisi.");
  }
  const trimmed = title.trim();
  if (!trimmed) {
    throw CommonError.BadRequest("Judul dokumen wajib diisi.");
  }
  return trimmed;
};
```

Pemakaian di kedua jalur upload.

---

### 🟡 D-14 — `AuditTrailUploader` Di-`new` di Method

**File:** `src/application/documents/DocumentSignatureUseCases.js`
**Prinsip Clean Code:** Dependency Inversion, Testability.

**Perbaikan:**

```js
constructor({
  // ...
  auditTrailUploader = null,
} = {}) {
  // ...
  this.auditTrailUploader = auditTrailUploader || new AuditTrailUploader(fileStorage);
}
```

Daftarkan di `src/container.js` sebagai dependency composition root.

---

### 🟡 D-15 — Fire-and-Forget Cleanup di Serverless

**File:** `src/application/documents/DocumentUseCases.js`
**Prinsip Clean Code:** Reliability, Explicit Dependency.

**Perbaikan:** Gunakan `lib/queue.js` untuk cleanup terpusat.

```js
async _cleanupUploadedFilesInBackground(filePaths, context = "storage cleanup") {
  const safePaths = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
  if (!safePaths.length) return;

  try {
    await this.cleanupQueue.enqueue({
      type: "delete_files",
      paths: safePaths,
      context,
    });
  } catch (err) {
    logger.warn(`[${context}] enqueue cleanup gagal: ${err.message}`);
    // Fallback inline
    for (const p of safePaths) {
      try { await this._safeDeleteUploadedFile(p); } catch (e) { logger.warn(e.message); }
    }
  }
}
```

Jika tidak memakai queue, jalankan **await** penuh.

---

### 🟢 D-16 — `consentTimestamp` ≠ `signedAt`

**File:** `src/application/documents/DocumentSignatureUseCases.js`
**Prinsip Clean Code:** Semantic Consistency.

**Perbaikan:** Satu `now` di `addPersonalSignature`, lalu dilempar ke mapper.

```js
const now = new Date();
const signatureDataArray = this._buildPersonalSignatureRows(
  signatures, documentVersionId, userId, auditData, now
);
// ...
const signaturesForPdf = mapCreatedSignaturesForPdf(
  signatures, createdSignatures, { user, auditData, now }
);
```

---

### 🟢 D-17 — Facade `...args`

**File:** `src/application/documents/DocumentUseCases.js`
**Prinsip Clean Code:** Explicit Signature, IDE Friendly.

**Perbaikan:**

```js
createDocument(userId, file, title, manualType) {
  return this.uploadUseCases.createDocument(userId, file, title, manualType);
}

confirmDirectUpload(userId, payload) {
  return this.uploadUseCases.confirmDirectUpload(userId, payload);
}

getAllDocuments(userId, search = "", page = 1, limit = 10, status = "") {
  return this.queryUseCases.getAllDocuments(userId, search, page, limit, status);
}

// dan seterusnya
```

---

## 5. Penambahan Folder & File Baru

Untuk menjaga konsistensi Clean Architecture, tambahkan file berikut:

```
src/
├── utils/
│   ├── idUtils.js              ← D-06
│   ├── cacheKeys.js            ← D-12
│   ├── documentHelpers.js      ← D-13
│   └── signatureMapper.js      ← D-09
├── config/
│   └── documentConstants.js    ← enum status, action, category
```

**Contoh isi `src/config/documentConstants.js`:**

```js
export const DocumentStatus = Object.freeze({
  PENDING: "pending",
  COMPLETED: "completed",
});

export const AuditAction = Object.freeze({
  SIGN_PERSONAL: "SIGN_DOCUMENT_PERSONAL",
  DELETE_DOCUMENT: "DELETE_DOCUMENT",
  HARD_DELETE_DOCUMENT: "HARD_DELETE_DOCUMENT",
  DELETE_VERSION: "DELETE_VERSION",
  ROLLBACK_VERSION: "ROLLBACK_DOCUMENT_VERSION",
});

export const SignatureMethod = Object.freeze({
  CANVAS: "canvas",
});
```

---

## 6. Rencana Kerja & Timeline

### Sprint 1 — Critical (P0)

| Hari | Task                                                           | PIC |
| ---- | -------------------------------------------------------------- | --- |
| D1   | D-01 Path traversal + unit test                                | BE  |
| D1   | D-02 Urutan deleteVersion                                      | BE  |
| D2   | D-03 Cleanup enqueue throw                                     | BE  |
| D3   | D-04 + D-05 Refactor `_executePersonalSigningSync` + transaksi | BE  |
| D4   | QA regression P0                                               | QA  |
| D5   | Perbaikan temuan QA                                            | BE  |

### Sprint 2 — High (P1)

| Hari | Task                          | PIC |
| ---- | ----------------------------- | --- |
| D6   | D-06 `idUtils.isSameId`       | BE  |
| D6   | D-07 `_resolveCurrentVersion` | BE  |
| D7   | D-08 Hash policy              | BE  |
| D7   | D-09 `signatureMapper`        | BE  |
| D8   | QA regression P1              | QA  |

### Sprint 3 — Medium & Low (P2–P3)

| Hari | Task                                       | PIC         |
| ---- | ------------------------------------------ | ----------- |
| D9   | D-10 s/d D-14                              | BE          |
| D10  | D-15 Queue cleanup + `container.js` update | BE + DevOps |
| D10  | D-16, D-17                                 | BE          |
| D11  | Refactor + dokumentasi                     | BE          |
| D12  | QA regression penuh                        | QA          |

---

## 7. Checklist Uji

### Security
- [ ] `confirmDirectUpload` menolak `..`, `\\`, path luar `documents/{userId}/`
- [ ] Non-owner ditolak 403

### Data Integrity
- [ ] Rollback signature jika PDF / enqueue / DB gagal
- [ ] Rollback version + document jika write kedua gagal
- [ ] File tidak terhapus sebelum DB delete sukses
- [ ] Tidak ada orphan signature / file

### Konsistensi
- [ ] Dedup hash bekerja antar dua jalur upload
- [ ] `consentTimestamp` === `signedAt`
- [ ] Judul selalu di-trim
- [ ] ID selalu dibandingkan dengan `String()`

### Clean Code
- [ ] Tidak ada `...args` di facade
- [ ] Tidak ada `console.warn`/`console.info` di modul Documents
- [ ] Tidak ada `this.context` di use case
- [ ] Tidak ada magic string
- [ ] Method ≤ 50 baris, cyclomatic complexity ≤ 12
- [ ] Tidak ada `new AuditTrailUploader` di dalam method

### Arsitektur
- [ ] `application/` tidak impor Prisma langsung
- [ ] `application/` tidak impor B2 SDK
- [ ] Dependency baru terdaftar di `src/container.js`
- [ ] `domain/` tetap pure (tidak impor layer lain)

### Regression
- [ ] Semua 53 test suite lama hijau
- [ ] Semua 594 test lama hijau
- [ ] Smoke test di staging

---

## 8. Definition of Done

- [ ] Semua temuan P0 dan P1 selesai & ter-cover test.
- [ ] Semua temuan P2 dan P3 selesai atau didokumentasikan alasan penundaan.
- [ ] Tidak ada `console.*` di modul Documents.
- [ ] Tidak ada `this.context` di use case.
- [ ] Tidak ada magic string baru.
- [ ] Semua validator, mapper, cache key dipusatkan di `src/utils/`.
- [ ] Semua konstanta di `src/config/documentConstants.js`.
- [ ] Dependency baru terdaftar di `src/container.js`.
- [ ] Semua method ≤ 50 baris & cyclomatic complexity ≤ 12.
- [ ] Coverage test modul Documents ≥ 80%.
- [ ] Linter clean (`npm run lint` → 0 warning).
- [ ] `npm test` → **53 suites passed, 594+ tests passed**.
- [ ] Dokumentasi internal diperbarui (wiki/README).

---

## 📌 Catatan Penutup

1. **Pisahkan PR per prioritas.** Jangan campur P0 dengan refactor P2/P3.
2. **Setiap perbaikan P0 wajib disertai test regresi.**
3. **D-05 (atomicity)** memerlukan dukungan `withTransaction` di `PrismaDocumentRepository` — koordinasikan dengan pemilik repository.
4. **D-14 (AuditTrailUploader)** harus terdaftar di `src/container.js` sebagai bagian composition root.
5. **D-15 (queue)** memerlukan kesepakatan dengan DevOps; alternatifnya pakai `await` penuh agar aman.
6. **Jaga konsistensi lintas modul** — pola yang sama dipakai di `group-documents/` dan `packages/`, jadi perbaikan ini bisa jadi template.

---

**Disusun oleh:** Tim Engineering
**Reviewer:** _(isi saat review)_
**Status:** Draft v2.0 — Clean Code Edition