# Rencana Refactor Document Signature dan Group Signature

Tanggal: 10 Juni 2026

## Tujuan

Dokumen ini mencatat rencana refactor agar logic tanda tangan personal dan group lebih rapi, konsisten dengan pola `PackageUseCases`, dan tidak lagi terkumpul di folder `src/services` sebagai business logic utama.

Target akhirnya:

- Business logic utama berada di `src/application`.
- File di `src/services` cukup menjadi compatibility export agar controller dan import lama tetap aman.
- `DocumentUseCases` tetap fokus ke lifecycle dokumen personal.
- `GroupDocumentUseCases` tetap fokus ke lifecycle dokumen grup.
- Logic tanda tangan dipisahkan ke use case khusus, tetapi tetap berada di domain folder yang relevan.

## Kondisi Saat Ini

### Personal Document

Saat ini lifecycle dokumen personal berada di:

```txt
src/application/documents/DocumentUseCases.js
```

Sedangkan proses tanda tangan personal berada di:

```txt
src/services/signatureService.js
```

Method utama:

```txt
SignatureService.addPersonalSignature(...)
```

Catatan:

- `DocumentUseCases` tidak memproses tanda tangan personal.
- `signatureService.js` berisi business logic yang cukup besar.
- Secara arsitektur, logic ini lebih cocok dipindah ke `src/application/documents`.

### Group Document

Saat ini lifecycle dokumen grup berada di:

```txt
src/application/group-documents/GroupDocumentUseCases.js
src/application/group-documents/GroupDocumentLifecycleUseCases.js
src/application/group-documents/GroupDocumentSignerUseCases.js
src/application/group-documents/GroupDocumentFinalizationUseCases.js
```

Sedangkan proses tanda tangan signer group berada di:

```txt
src/services/groupSignatureService.js
```

Method utama:

```txt
GroupSignatureService.saveDraft(...)
GroupSignatureService.updateDraftPosition(...)
GroupSignatureService.deleteDraft(...)
GroupSignatureService.signDocument(...)
GroupSignatureService.rejectDocument(...)
```

Catatan:

- `GroupDocumentFinalizationUseCases` sudah berada di `application/group-documents`.
- Tetapi signing per signer masih berada di `services/groupSignatureService.js`.
- Agar konsisten, logic group signature sebaiknya dipindah ke `application/group-documents`.

### Package

Package sudah lebih rapi karena sudah memakai pola facade dan use case terpisah:

```txt
src/application/packages/PackageUseCases.js
src/application/packages/PackageSigningUseCases.js
src/application/packages/PackageSigningJobUseCases.js
```

Pola ini bisa dijadikan referensi untuk refactor signature personal dan group.

## Struktur Target

### Personal Document

Struktur target:

```txt
src/application/documents/
  DocumentUseCases.js
  DocumentUploadUseCases.js
  DocumentQueryUseCases.js
  DocumentMetadataUseCases.js
  DocumentVersionUseCases.js
  DocumentTrashUseCases.js
  DocumentFileUrlUseCases.js
  DocumentSignatureUseCases.js
  DocumentSignatureJobUseCases.js
```

Pembagian tanggung jawab:

| File | Tanggung jawab |
| --- | --- |
| `DocumentUseCases.js` | Facade lifecycle dokumen personal dan delegasi ke use case kecil |
| `DocumentUploadUseCases.js` | Upload dokumen personal dan cleanup file upload |
| `DocumentQueryUseCases.js` | List, detail, dan history dokumen |
| `DocumentMetadataUseCases.js` | Update judul dan tipe dokumen |
| `DocumentVersionUseCases.js` | Delete version dan rollback ke versi awal |
| `DocumentTrashUseCases.js` | Soft delete, list trash, restore dokumen |
| `DocumentFileUrlUseCases.js` | Signed URL dokumen, versi, file path, audit trail |
| `DocumentSignatureUseCases.js` | Proses tanda tangan personal |
| `DocumentSignatureJobUseCases.js` | Logic job/idempotency personal signing |

Compatibility export:

```js
// src/services/signatureService.js
export { DocumentSignatureUseCases as SignatureService } from "../application/documents/DocumentSignatureUseCases.js";
```

### Group Document

Struktur target:

```txt
src/application/group-documents/
  GroupDocumentUseCases.js
  GroupDocumentLifecycleUseCases.js
  GroupDocumentSignerUseCases.js
  GroupDocumentFinalizationUseCases.js
  GroupDocumentSignatureUseCases.js
  GroupDocumentSignatureDraftUseCases.js
  GroupDocumentSignatureSigningUseCases.js
  GroupDocumentSignatureRejectionUseCases.js
```

Pembagian tanggung jawab:

| File | Tanggung jawab |
| --- | --- |
| `GroupDocumentUseCases.js` | Facade lifecycle dokumen grup |
| `GroupDocumentLifecycleUseCases.js` | Create, assign, unassign, delete, restore, detail |
| `GroupDocumentSignerUseCases.js` | Update daftar signer dokumen grup |
| `GroupDocumentFinalizationUseCases.js` | Finalisasi PDF setelah semua signer selesai |
| `GroupDocumentSignatureUseCases.js` | Facade untuk operasi signature group |
| `GroupDocumentSignatureDraftUseCases.js` | Save draft, update posisi draft, delete draft |
| `GroupDocumentSignatureSigningUseCases.js` | Signer melakukan tanda tangan final |
| `GroupDocumentSignatureRejectionUseCases.js` | Reject dokumen group |

Compatibility export:

```js
// src/services/groupSignatureService.js
export { GroupDocumentSignatureUseCases as GroupSignatureService } from "../application/group-documents/GroupDocumentSignatureUseCases.js";
```

## Alur Setelah Refactor

### Personal Signing

```txt
signatureController
  -> SignatureService
  -> DocumentSignatureUseCases
  -> DocumentSignatureJobUseCases atau sync signing
```

`DocumentUseCases` tetap tidak perlu tahu detail proses signing personal.

### Group Signing

```txt
groupSignatureController
  -> GroupSignatureService
  -> GroupDocumentSignatureUseCases
  -> GroupDocumentSignatureDraftUseCases
  -> GroupDocumentSignatureSigningUseCases
  -> GroupDocumentSignatureRejectionUseCases
```

Finalisasi tetap:

```txt
groupSignatureController atau groupDocumentController
  -> GroupDocumentUseCases
  -> GroupDocumentFinalizationUseCases
```

Dengan pola ini, peran menjadi jelas:

- `GroupDocumentSignatureUseCases.signDocument` menyimpan tanda tangan final signer.
- `GroupDocumentFinalizationUseCases.finalizeGroupDocument` membakar semua tanda tangan final ke PDF.

## Strategi Migrasi

### Tahap 1: Amankan test dan kontrak publik

Prioritas: High

Langkah:

- Jalankan test terkait signature personal dan group.
- Catat test yang masih memakai constructor lama.
- Pastikan controller masih memanggil method yang sama:
  - `addPersonalSignature`
  - `saveDraft`
  - `updateDraftPosition`
  - `deleteDraft`
  - `signDocument`
  - `rejectDocument`
- Jangan ubah route dan response shape pada tahap ini.

Output:

- Test baseline jelas.
- Risiko perubahan kontrak API lebih kecil.

### Tahap 2: Pindahkan personal signature ke application/documents

Prioritas: Medium

Langkah:

- Buat `DocumentSignatureUseCases.js`.
- Pindahkan logic dari `src/services/signatureService.js`.
- Bila terlalu besar, pisahkan job/idempotency ke `DocumentSignatureJobUseCases.js`.
- Ubah `src/services/signatureService.js` menjadi compatibility export.
- Jalankan test signature personal.

Catatan:

- Jangan gabungkan ke `DocumentUseCases`.
- `DocumentUseCases` tetap fokus lifecycle dokumen.

### Tahap 3: Pindahkan group signature ke application/group-documents

Prioritas: Medium

Langkah:

- Buat `GroupDocumentSignatureUseCases.js` sebagai facade.
- Buat `GroupDocumentSignatureDraftUseCases.js`.
- Buat `GroupDocumentSignatureSigningUseCases.js`.
- Buat `GroupDocumentSignatureRejectionUseCases.js`.
- Pindahkan logic dari `src/services/groupSignatureService.js`.
- Ubah `src/services/groupSignatureService.js` menjadi compatibility export.
- Jalankan test group signature.

Catatan:

- `signDocument` tetap berada di area group signature, bukan di `GroupDocumentFinalizationUseCases`.
- `finalizeGroupDocument` tetap berada di `GroupDocumentFinalizationUseCases`.

### Tahap 4: Rapikan DocumentUseCases

Prioritas: Medium

Langkah:

- Pecah `DocumentUseCases.js` menjadi use case kecil:
  - upload
  - query
  - metadata
  - version
  - trash
  - file URL
- Pertahankan `DocumentUseCases.js` sebagai facade agar controller tidak berubah.
- Sesuaikan test yang masih memakai mock repository lama.

Catatan:

- Test saat ini perlu disesuaikan karena sebagian masih expect method lama seperti `documentRepository.update`, sementara kode production sudah memakai `updateMetadata`.
- Test rollback juga perlu mock `documentRepository.rollbackToVersion`.

### Tahap 5: Bersihkan services

Prioritas: Low

Langkah:

- Pastikan file di `src/services` hanya berisi export compatibility untuk area yang sudah pindah.
- Update komentar atau dokumentasi agar developer baru tahu logic utama berada di `src/application`.
- Jangan hapus alias lama sebelum seluruh import/test sudah stabil.

## Risiko dan Mitigasi

| Risiko | Dampak | Mitigasi |
| --- | --- | --- |
| Constructor lama di test masih dipakai | Test gagal walau runtime aman | Update test ke object DI atau sediakan compatibility constructor sementara |
| Controller response berubah | Frontend bisa rusak | Jangan ubah response shape saat refactor |
| `groupSignatureService.signDocument` salah dipindah ke finalization | Alur group jadi rancu | Pisahkan signer action dan admin finalization |
| Import lama rusak | App gagal start | Jadikan `src/services/*.js` sebagai compatibility export |
| Refactor terlalu besar dalam satu commit | Sulit review dan rollback | Pecah commit per area: personal, group, document lifecycle |

## Prioritas Pengerjaan

| Prioritas | Item | Alasan |
| --- | --- | --- |
| High | Amankan test dan kontrak publik signature | Refactor signing menyentuh flow penting dan user-facing |
| Medium | Pindahkan personal signature ke `application/documents` | Struktur lebih rapi dan konsisten |
| Medium | Pindahkan group signature ke `application/group-documents` | Group signer flow lebih mudah dirawat |
| Medium | Pecah `DocumentUseCases` menjadi beberapa file | Maintainability meningkat, file tidak terlalu besar |
| Low | Bersihkan `services` menjadi compatibility export | Tidak mendesak, tetapi bagus untuk kerapian jangka panjang |

## Rekomendasi Urutan Commit

1. `test: align signature service tests with current DI`
2. `refactor: move personal signature logic to document application layer`
3. `refactor: split personal signature job helpers`
4. `refactor: move group signature logic to group document application layer`
5. `refactor: split group signature draft signing rejection use cases`
6. `refactor: keep services as compatibility exports`
7. `refactor: split document lifecycle use cases`
8. `test: update document and group signature regression tests`

## Keputusan Desain

Rekomendasi utama:

- Jangan membuat satu `SignatureUseCases` global untuk personal, group, dan package.
- Pertahankan pemisahan berdasarkan konteks:
  - personal signature di `application/documents`
  - group signature di `application/group-documents`
  - package signing di `application/packages`
- Gunakan facade agar controller tetap stabil.
- Gunakan pola Package sebagai referensi refactor.

Dengan struktur ini, kode lebih rapi tanpa mengorbankan alur bisnis yang sudah berjalan.

## Checklist Pengerjaan

### Phase 1: Amankan Test & Kontrak

| # | Task | Status |
|---|------|--------|
| 1 | Jalankan test baseline signature personal & group | ✅ Done |
| 2 | Catat method publik yang dipanggil controller | ✅ Done |
| 3 | Pastikan response shape tidak berubah | ✅ Done |

### Phase 2: Personal Signature Migration

| # | Task | Status |
|---|------|--------|
| 4 | Buat `DocumentSignatureUseCases.js` | ✅ Done |
| 5 | Buat `DocumentSignatureJobUseCases.js` | ✅ Done |
| 6 | Pindahkan logic dari `signatureService.js` | ✅ Done |
| 7 | Ubah `signatureService.js` jadi compatibility export | ✅ Done |
| 8 | Update test `signatureService.test.js` | ✅ Done (21 test, rewrite ke DocumentSignatureUseCases) |
| 9 | Jalankan test personal signature | ✅ Done (21/21 pass) |

### Phase 3: Group Signature Migration

| # | Task | Status |
|---|------|--------|
| 10 | Buat `GroupDocumentSignatureUseCases.js` (facade) | ✅ Done |
| 11 | Buat `GroupDocumentSignatureDraftUseCases.js` | ✅ Done |
| 12 | Buat `GroupDocumentSignatureSigningUseCases.js` | ✅ Done |
| 13 | Buat `GroupDocumentSignatureRejectionUseCases.js` | ✅ Done |
| 14 | Update `GroupDocumentUseCases.js` facade — tambah delegasi signature | ✅ Done |
| 15 | Ubah `groupSignatureService.js` jadi compatibility export | ✅ Done |
| 16 | Update test `groupSignatureService.test.js` | ✅ Done (36 test, rewrite ke GroupDocumentSignatureUseCases) |
| 17 | Jalankan test group signature | ✅ Done (36/36 pass) |

### Phase 4: DocumentUseCases Split

| # | Task | Status |
|---|------|--------|
| 18 | Pecah `DocumentUseCases.js` jadi 6 use case kecil | ✅ Done (Upload, Query, Metadata, Version, Trash, FileUrl) |
| 19 | Pertahankan `DocumentUseCases.js` sebagai facade | ✅ Done |
| 20 | Update test document lifecycle | ✅ Done (38/38 pass) |

### Phase 5: Cleanup

| # | Task | Status |
|---|------|--------|
| 21 | Bersihkan `services` jadi compatibility export saja | ✅ Done (signatureService, groupSignatureService, documentService, groupDocumentService) |
| 22 | Update dokumentasi | ✅ Done |

### Final

| # | Task | Status |
|---|------|--------|
| 23 | Jalankan semua test dan pastikan lolos | ✅ Done (141/141 pass di suite terkait refactor; failure lain pre-existing) |
| 24 | Commit dan push hasil refactor | ⬜ Pending (menunggu persetujuan) |

## Hasil Phase 1: Baseline & Kontrak

Tanggal eksekusi: 17 Juni 2026

### 1. Hasil Test Baseline

| Test Suite | Total | Pass | Fail | Keterangan |
|---|---|---|---|---|
| `signatureService.test.js` | 42 | 0 | 42 | Pre-existing broken (constructor + missing methods) |
| `groupSignatureService.test.js` | 39 | 0 | 39 | Pre-existing broken (constructor + missing methods) |
| `signatureController.test.js` | 40 | 8 | 32 | Pre-existing broken (constructor signature mismatch) |
| `groupSignatureController.test.js` | 26 | 5 | 21 | Pre-existing broken (asyncHandler + mock mismatch) |
| **Total** | **147** | **13** | **134** | |

#### Penyebab kegagalan pre-existing (sudah broken sebelum refactor):

1. **Service test pakai positional args** — Test memanggil `new SignatureService(repo1, repo2, ...)` tapi service sudah pakai object DI `constructor({ repo1, repo2, ... })`.
2. **Method tidak ada** — Test memanggil `_checkVersionLimit`, `getVerificationDetails`, `unlockVerification`, `verifyUploadedFile` yang sudah tidak ada di `SignatureService`/`GroupSignatureService`. Method-method ini sudah dipindah ke `verificationService` terpisah.
3. **Controller test signature** — Test memanggil `createSignatureController(docSvc, sigSvc, pkgSvc, groupSvc)` (4 param) tapi controller sudah pakai `createSignatureController(signatureService, verificationService)` (2 param).
4. **asyncHandler behavior** — Test expect `res.status(400).json(...)` tapi controller pakai `asyncHandler` yang forward error ke `next(err)`.

### 2. Method Publik yang Dipanggil Controller

#### signatureController.js

Controller menerima: `(signatureService, verificationService)`

| Method | Service | Parameter |
|---|---|---|
| `addPersonalSignature` | `signatureService` | `(userId, documentVersionId, signatures, auditData, options, req, extras)` |
| `searchVerificationDetails` | `verificationService` | `(signatureId)` |
| `searchUnlock` | `verificationService` | `(signatureId, accessCode)` |
| `searchVerifyFile` | `verificationService` | `(signatureId, fileBuffer, accessCode)` |

#### groupSignatureController.js

Controller menerima: `(groupSignatureService, groupDocumentService, io)`

| Method | Service | Parameter |
|---|---|---|
| `signDocument` | `groupSignatureService` | `(userId, documentId, signatureData, auditData, req)` |
| `saveDraft` | `groupSignatureService` | `(userId, documentId, signatureData)` |
| `updateDraftPosition` | `groupSignatureService` | `(userId, signatureId, positionData)` |
| `deleteDraft` | `groupSignatureService` | `(userId, signatureId)` |
| `rejectDocument` | `groupSignatureService` | `(userId, documentId, reason)` |
| `finalizeGroupDocument` | `groupDocumentService` | `(groupId, documentId, adminId, extras)` |

### 3. Verifikasi Response Shape

Semua response shape **konsisten** antara kode lama dan baru:

| Method | Response Shape | Status |
|---|---|---|
| `addPersonalSignature` (sync) | `{ versionId, url, accessCode, auditTrailUrl, mode: "sync" }` | ✅ Konsisten |
| `addPersonalSignature` (job) | `{ jobId, status, reused, mode: "job" }` | ✅ Konsisten |
| `saveDraft` | result object dari repository | ✅ Konsisten |
| `updateDraftPosition` | `{ id, ...positionData }` | ✅ Konsisten |
| `deleteDraft` | `boolean` | ✅ Konsisten |
| `signDocument` | `{ ...finalSignature, isComplete, readyToFinalize, remainingSigners, message }` | ✅ Konsisten |
| `rejectDocument` | `{ message, documentId, reason }` | ✅ Konsisten |

## Ringkasan Hasil Refactor

Tanggal selesai: 17 Juni 2026

### Struktur akhir `src/application/documents/`

```txt
DocumentUseCases.js              — Facade + shared helpers (verifyAccess, emitToGroup, invalidateCache)
DocumentUploadUseCases.js        — createDocument
DocumentQueryUseCases.js         — getAllDocuments, getDocumentHistory
DocumentMetadataUseCases.js      — updateDocument (title/type)
DocumentVersionUseCases.js       — deleteVersion, useOldVersion (rollback)
DocumentTrashUseCases.js         — deleteDocument, getMyDeletedDocuments, restoreMyDocument
DocumentFileUrlUseCases.js       — getDocumentFileUrl, getVersionFileUrl, getDocumentFilePath, getAuditTrailUrl
DocumentSignatureUseCases.js     — addPersonalSignature (sync + job path)
DocumentSignatureJobUseCases.js  — Job idempotency, enqueue, cleanup race
```

### Struktur akhir `src/application/group-documents/`

```txt
GroupDocumentUseCases.js                     — Facade lifecycle dokumen grup
GroupDocumentLifecycleUseCases.js            — Create, assign, unassign, delete, restore, detail
GroupDocumentSignerUseCases.js               — Update daftar signer
GroupDocumentFinalizationUseCases.js         — Finalisasi PDF setelah semua signer selesai
GroupDocumentSignatureUseCases.js            — Facade signature group (dual-mode constructor)
GroupDocumentSignatureDraftUseCases.js       — saveDraft, updateDraftPosition, deleteDraft
GroupDocumentSignatureSigningUseCases.js     — signDocument + notify admins
GroupDocumentSignatureRejectionUseCases.js   — rejectDocument
```

### Compatibility exports di `src/services/`

| File lama | Re-export dari |
|---|---|
| `signatureService.js` | `DocumentSignatureUseCases as SignatureService` |
| `groupSignatureService.js` | `GroupDocumentSignatureUseCases as GroupSignatureService` |
| `documentService.js` | `DocumentUseCases as DocumentService` |
| `groupDocumentService.js` | `GroupDocumentUseCases as GroupDocumentService` |

### Bug fix selama refactor

| File | Bug | Fix |
|---|---|---|
| `DocumentSignatureUseCases.js:157` | `SignatureError.BadRequest()` tidak ada | Ganti ke `CommonError.BadRequest()` |

### Hasil test setelah refactor

| Test Suite | Sebelum | Sesudah |
|---|---|---|
| `signatureService.test.js` | 0/42 pass (pre-existing broken) | 21/21 pass |
| `groupSignatureService.test.js` | 0/39 pass (pre-existing broken) | 36/36 pass |
| `documentService.test.js` | 25/38 pass (pre-existing broken) | 38/38 pass |
| **Total** | **25/119** | **95/95** |
