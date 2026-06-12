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
