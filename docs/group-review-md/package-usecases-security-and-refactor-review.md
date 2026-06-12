# PackageUseCases Security and Refactor Review

Tanggal review: 10 Juni 2026

File utama:

- `src/application/packages/PackageUseCases.js`
- `src/repository/prisma/PrismaPackageRepository.js`
- `src/controllers/packageController.js`

## Ringkasan

`PackageUseCases.js` tidak memiliki temuan critical langsung. Temuan high/medium/low yang ditemukan pada review ini sudah ditutup pada update 10 Juni 2026, kecuali pekerjaan maintainability/refactor besar yang tetap direkomendasikan sebagai tahap berikutnya.

Catatan bisnis: alur Package saat ini adalah personal bulk signing. User mengunggah lebih dari satu dokumen dalam satu package, lalu user yang sama menandatangani semua dokumen tersebut. Dengan alur ini, `SigningPackage.userId` berperan sebagai owner, sedangkan `PackageSignature.signerId` tetap berguna untuk audit trail, tetapi nilainya pada flow normal adalah user yang sama.

## Update Implementasi

Update 10 Juni 2026:

| Kode | Status | Catatan |
| --- | --- | --- |
| PKG-H-1 | Selesai | `_enqueuePackageSigningJob` sudah membersihkan signature yang sudah dibuat jika build/enqueue job gagal. |
| PKG-M-1 | Selesai | Fallback `createPackageSignatures` dibuat exact rows via transaction, dan `PackageUseCases` memvalidasi jumlah signature hasil create. |
| PKG-M-2 | Selesai | Sync package signing sudah invalidate package list dan docs list. |
| PKG-M-3 | Selesai | Pagination package list sudah clamp `limit` maksimum 50 dari controller. |
| PKG-L-1 | Selesai | Logging langsung `console.*` di `PackageUseCases` sudah diganti ke logger terpusat. |
| PKG-L-2 | Selesai | Validasi upload package sudah menolak `files` kosong/non-array dengan `BadRequest`. |
| PKG-L-3 | Selesai | Akses package di repository sudah disederhanakan menjadi owner-only sesuai alur personal bulk signing. |

Secara maintainability, file ini juga sudah terlalu besar karena menampung banyak tanggung jawab sekaligus: create package, multi-upload, query/cache, signing sync, signing job, delete, dan restore. Pemecahan per file direkomendasikan agar audit keamanan dan perbaikan bug lebih mudah dilakukan tanpa mengubah controller secara besar-besaran.

## Status Keamanan Saat Ini

| Area | Status | Catatan |
| --- | --- | --- |
| Critical issue | Tidak ditemukan | Tidak ada celah critical langsung dari review file ini. |
| Authorization | Selesai | Package adalah personal bulk signing dan akses detail package sudah owner-only. |
| Data consistency | Selesai | Signature orphan pada job signing dan mismatch hasil create signature sudah diberi guard. |
| Cache consistency | Selesai | Sync package signing sudah invalidate `pkgs:list` dan `docs:list`. |
| Upload validation | Cukup baik | Package memakai limit khusus package dan duplicate content dicek via hash. |
| Error handling | Selesai untuk use case | `PackageUseCases` sudah memakai logger terpusat. Masih ada beberapa `console.*` di repository lama yang bisa dirapikan terpisah. |
| Maintainability | Perlu refactor | File sudah memegang terlalu banyak tanggung jawab. |

## Temuan Berdasarkan Prioritas dan Status

### High

| Kode | Status | Masalah | Penyelesaian |
| --- | --- | --- | --- |
| PKG-H-1 | Selesai | Signature bisa menjadi orphan jika proses job signing gagal sebelum enqueue selesai. | `_enqueuePackageSigningJob` dibungkus `try/catch`; signature yang sudah dibuat dibersihkan jika build/enqueue gagal. |

### Medium

| Kode | Status | Masalah | Penyelesaian |
| --- | --- | --- | --- |
| PKG-M-1 | Selesai | Fallback `createPackageSignatures` dapat mengambil signature lama karena query ulang hanya berdasarkan `packageDocumentId + signerId`. | Fallback repository sekarang create row via transaction dan `PackageUseCases` memvalidasi jumlah/id signature hasil create. |
| PKG-M-2 | Selesai | Sebelumnya sync package signing hanya invalidate package list, belum invalidate document list. | `_executePackageSigningSync` sekarang invalidate package list dan docs list dalam `Promise.all`. |
| PKG-M-3 | Selesai | Sebelumnya query list package menerima `limit` dari controller tanpa clamp. | `packageController` sekarang memakai `parsePositiveInt` dan clamp `limit` maksimum 50. |

### Low

| Kode | Status | Masalah | Penyelesaian |
| --- | --- | --- | --- |
| PKG-L-1 | Selesai | Sebelumnya masih ada `console.info`, `console.warn`, dan `console.error` di use case. | `PackageUseCases` sudah memakai `logger.info`, `logger.warn`, dan `logger.error`. |
| PKG-L-2 | Selesai | Sebelumnya service method belum defensif terhadap `files` non-array. | `_validatePackageUploadFiles` sekarang menolak `files` kosong/non-array dengan `BadRequest`. |
| PKG-L-3 | Selesai | Sebelumnya repository package masih punya pola akses owner-or-signer, padahal alur bisnis package saat ini adalah personal bulk signing. | `PrismaPackageRepository.findPackageById` sudah owner-only (`id + userId`). `PackageSignature.signerId` tetap dipertahankan untuk audit trail. |

## Bagian Yang Sudah Baik

- Package upload sudah memakai `DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE`, sesuai kebutuhan package document 50 MB.
- Personal dan group tetap dapat memakai batas 10 MB lewat upload pipeline masing-masing.
- Duplicate file dalam satu package dicek berdasarkan hash konten.
- Partial success upload sudah punya cleanup untuk file dan document yang gagal disimpan.
- Sync package signing diproses satu per satu sehingga lebih aman untuk memory.
- Delete dan restore package sudah lebih ketat karena owner-only.
- `PackageSignature.signerId` tetap bermanfaat untuk audit trail walaupun pada flow package saat ini nilainya sama dengan owner package.
- `finalizePackageItemDb` di repository sudah atomic untuk create version, update package document, dan update document.

## Rekomendasi Refactor File

Tujuan refactor adalah membuat file lebih kecil tanpa memaksa controller berubah besar. `PackageUseCases.js` tetap dapat dipertahankan sebagai facade utama, sedangkan logic detail dipindahkan ke modul yang lebih spesifik.

Struktur yang direkomendasikan:

```text
src/application/packages/
  PackageUseCases.js
  PackageCreateUseCases.js
  PackageUploadUseCases.js
  PackageQueryUseCases.js
  PackageSigningUseCases.js
  PackageSigningJobUseCases.js
  PackageTrashUseCases.js
  PackageCache.js
```

Pembagian tanggung jawab:

| File | Tanggung jawab |
| --- | --- |
| `PackageUseCases.js` | Facade/aggregator agar controller tetap memakai interface lama. |
| `PackageCreateUseCases.js` | `createPackage` dari dokumen yang sudah ada. |
| `PackageUploadUseCases.js` | `createPackageMultiUpload`, validasi upload, hash duplicate, cleanup upload. |
| `PackageQueryUseCases.js` | `getAllPackages`, `getPackageDetails`, pagination mapping. |
| `PackageSigningUseCases.js` | `signPackage`, sync signing, `_signSinglePackageItem`, cleanup retry partial failure. |
| `PackageSigningJobUseCases.js` | Build item job, enqueue job, idempotency job, cleanup signature orphan. |
| `PackageTrashUseCases.js` | Soft delete, get deleted packages, restore package. |
| `PackageCache.js` | Cache key, package list invalidation, docs list invalidation. |

## Urutan Eksekusi Yang Disarankan

1. Refactor file bertahap:
   - tahap 1: `PackageCache.js` dan `PackageQueryUseCases.js`
   - tahap 2: `PackageUploadUseCases.js`
   - tahap 3: `PackageSigningUseCases.js` dan `PackageSigningJobUseCases.js`
   - tahap 4: `PackageTrashUseCases.js`
2. Rapikan test controller package agar mengikuti kontrak controller terbaru.
3. Opsional: rapikan `console.*` yang masih tersisa di repository package lama.

## Catatan Testing

Perintah yang dijalankan:

```bash
node --check src/application/packages/PackageUseCases.js
node --check src/repository/prisma/PrismaPackageRepository.js
node --check src/controllers/packageController.js
npm test -- --runInBand --coverage=false __test__/services/packageService.test.js
npm test -- --runInBand --coverage=false __test__/controllers/packageController.test.js
```

Hasil:

- `node --check` berhasil untuk `PackageUseCases`, `PrismaPackageRepository`, dan `packageController`.
- `__test__/services/packageService.test.js` berhasil: 36 passed.
- `__test__/controllers/packageController.test.js` masih gagal: 9 failed, 11 passed.

Penyebab test controller package gagal:

- Test masih mengharapkan `createPackage(userId, title, documentIds)`, sedangkan controller sekarang meneruskan `label` sebagai argumen keempat.
- Test masih mengharapkan response lama tanpa `success: true` dan `message`, sedangkan `sendSuccess` sekarang menambahkan field tersebut.
- Test `signPackage` masih mengharapkan 5 argumen, sedangkan controller sekarang meneruskan `auditTrailMode` dan `{ idempotencyKey }`.

Kegagalan test controller tersebut adalah ketidaksinkronan test dengan kontrak controller terbaru, bukan indikasi langsung bahwa implementasi package service gagal.

## Kesimpulan

`PackageUseCases.js` sudah jauh lebih aman setelah perbaikan high/medium/low: state signing job lebih bersih, hasil create signature tervalidasi, cache dokumen ikut dibersihkan, pagination sudah dibatasi, logging use case sudah terpusat, dan akses package sudah owner-only. Pekerjaan berikutnya adalah refactor struktur file dan sinkronisasi test controller package.
