# Audit Keamanan Modul Paket Dokumen (Package Document) - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Tahap | 4 - Paket Dokumen (Package Document) |
| Tanggal audit | 25 Oktober 2026 |
| Status | Selesai (review statis + unit test terarah + audit dependensi) |
| Metode | Pembacaan kode, penelusuran route -> controller -> use case -> repository -> Prisma extension/storage, `npm audit --omit=dev`, dan Jest |
| Cakupan | `packageRoutes`, `packageController`, seluruh use case Package Document, `PrismaPackageRepository`, `DocumentAccessGuard`, upload pipeline dan storage cleaner yang dipakai paket, `PrismaDocumentRepository` (metode yang dipakai paket), `PrismaHistoryRepository`/`PrismaDashboardRepository` (bagian paket), worker outcome paket, cron cleanup, idempotency, rate limit, schema, dan container |
| Di luar cakupan | Audit ulang Authentication, Single Document, Group Management, dan Group Document; signing worker/PDF engine secara mendalam; frontend; konfigurasi cloud/B2; uji penetrasi dinamis; dan audit konfigurasi deployment |

> Dokumen ini adalah hasil Tahap 4. Authentication, Single Document, dan Group Document sudah diaudit pada dokumen terpisah. Package Document memakai beberapa komponen bersama dengan modul lain; komponen tersebut hanya dibahas sebatas dampaknya pada paket. Temuan pada kode bersama yang sudah tercatat di dokumen lain dirujuk, bukan diduplikasi.

---

## 1. Ringkasan Eksekutif

Package Document memiliki beberapa kontrol dasar yang baik: seluruh route paket memakai autentikasi, detail dan daftar paket dibatasi pada pemilik, trash lookup juga dibatasi pada pemilik, idempotency tersedia pada create/upload/confirm dan jalur job signing, upload multipart melewati `FileUploadPipeline`, ukuran file dan jumlah dokumen dibatasi, finalisasi item memakai row lock dan transaksi, serta detail paket tidak mengirim gambar tanda tangan, access code, IP address, atau user agent ke client.

Namun, paket diperlakukan sebagai "amplop" yang dapat berisi dokumen apa pun yang dapat dibaca pembuatnya, tanpa memeriksa kepemilikan atau mandat tanda tangan. Dampaknya jauh lebih besar daripada sekadar pengelompokan dokumen. Lima prioritas utama:

1. **K-01 - Paket menjadi jalur signing lintas pemilik dan bypass alur grup.** `createPackage` hanya memakai `DocumentAccessGuard`, yang mengizinkan signer grup, signer personal, dan signer paket lama. Saat `signPackage`, akses dokumen tidak diperiksa ulang; pemilik paket menandatangani semua dokumen sebagai dirinya sendiri, lalu `finalizePackageItemDb` menandai dokumen `COMPLETED`. Signer grup yang masih PENDING, atau mantan anggota yang baris signer-nya belum dibersihkan, dapat menyelesaikan dokumen grup secara sepihak.
2. **K-02 - Penghapusan paket menghapus dokumen milik pihak lain, termasuk secara permanen.** `deletePackage` melakukan soft delete pada setiap dokumen di paket tanpa memeriksa `document.userId`, status, tipe, atau apakah dokumen dipakai paket lain. `hardDeletePackage` kemudian menghapus baris dokumen secara fisik. Pemilik paket dapat menghapus dokumen grup atau dokumen personal orang lain yang hanya ia baca sebagai signer.
3. **H-01 - Finalisasi paket tidak memeriksa versi aktif.** `finalizePackageItemDb` membuat versi baru dari `docVersion` lama dan secara unconditional mengubah `currentVersionId` dokumen. Jika dokumen sudah memiliki revisi lebih baru atau sedang dalam alur grup, signing paket lama dapat mengembalikan dokumen ke versi lama, menimpa revisi baru, dan menandainya selesai.
4. **H-02 - Signature paket tidak pernah berstatus SIGNED.** Baris `PackageSignature` dibuat tanpa `status`/`signedAt`, repository memberi default `DRAFT`, dan tidak ada kode yang mengubahnya setelah PDF berhasil dibuat. Paket dan dokumen tetap ditandai `completed`, `signedCount` selalu 0, sedangkan history dan dashboard menampilkan signature sebagai "SIGNED" berdasarkan `createdAt`.
5. **H-03 - Direct upload paket tidak memverifikasi isi file.** Jalur presigned/confirm hanya memeriksa prefix path, keberadaan objek, ukuran, dan hash dari client atau ETag. Tidak ada unduhan ulang, hash server-side, magic bytes, validasi PDF terenkripsi, atau PDF image-only. Presigned URL juga meneruskan `contentType` mentah dari client dan tidak membatasi panjang objek.

### Matriks Severitas

| Severitas | Jumlah | ID |
|---|---:|---|
| Kritis | 2 | K-01, K-02 |
| Tinggi | 3 | H-01 s.d. H-03 |
| Sedang | 9 | M-01 s.d. M-09 |
| Rendah | 5 | L-01 s.d. L-05 |
| **Total temuan** | **19** | |

Catatan: 19 kerentanan dependensi produksi tidak dihitung ulang sebagai temuan baru. Temuan tersebut sudah dicatat sebagai **H-07 pada `Audit-Authentication.md`** dan diringkas pada Bagian 9.

---

## 2. Metodologi dan Cakupan

### 2.1 Pendekatan

- **Static application security testing (manual):** seluruh rantai Package Document dibaca, termasuk route, controller, facade, sub-use-case, repository, Prisma extension, upload pipeline, storage cleaner, worker finalization, cron cleanup, idempotency, rate limit, dan schema.
- **Analisis otorisasi per-operasi:** setiap endpoint dipetakan ke guard yang dipakai, lalu dibandingkan dengan operasi yang benar-benar dilakukan. Fokus pada perbedaan hak baca, hak pembuatan paket, hak signing, hak hapus, dan hak restore.
- **Analisis lifecycle:** status paket `draft`, `completed`, dan `partial_failure` diperiksa terhadap operasi yang diizinkan. Perhatian khusus pada kemungkinan paket lama menimpa versi dokumen yang lebih baru.
- **Analisis soft delete:** perilaku `findUnique`, `findFirst`, `findMany`, `delete`, dan raw query diperiksa terhadap `softDeleteMiddleware`, terutama karena `DocumentAccessGuard` menerima dokumen dari `findById` yang memakai `findUnique`.
- **Analisis integritas bukti:** status `PackageSignature`, `signedAt`, `signedCount`, history, dashboard, verifikasi publik, dan audit dibandingkan dengan state akhir paket.
- **Targeted unit test:** menjalankan seluruh test Package Document yang tersedia untuk melihat kondisi awal dan kesesuaian kontrak.
- **Dependency audit:** `npm audit --omit=dev` untuk dependensi produksi.
- **Verifikasi schema:** constraint, index, foreign key, dan `onDelete` diperiksa di `prisma/schema.prisma` karena beberapa asumsi keamanan bergantung pada constraint yang tidak ada.

### 2.2 Perintah yang Dijalankan

```powershell
npx jest --coverage=false --runInBand --forceExit --json --outputFile="$env:TEMP/package-jest.json" __test__/unit/application/packages
npm audit --omit=dev
```

### 2.3 Catatan

- Audit ini **bukan penetration test**. Temuan otorisasi, soft delete, signing lintas pemilik, direct upload, dan race condition perlu direproduksi di staging dengan data nyata.
- Nomor baris mengacu pada working tree saat audit dan dapat bergeser setelah perubahan kode.
- Tidak ada kode sumber yang diubah selama audit ini. Dokumen ini hanya berisi temuan dan rekomendasi.
- Nilai hash, storage key, access code, IP address, dan isi file tidak ditampilkan di dokumen ini.
- Unit test yang gagal tidak diperbaiki dalam audit ini; penyebabnya dianalisis sebagai contract drift.

### 2.4 Risiko Bersama dengan Modul Lain

- **Soft delete:** akar masalah `findUnique` yang tidak difilter sama dengan **H-01 pada `Audit-Document.md`**. Pada Package Document dampaknya adalah dokumen yang sudah dihapus tetap dapat dimasukkan ke paket dan ditandatangani.
- **Direct upload:** mekanisme presigned/confirm yang memercayai hash client sama dengan **H-02 pada `Audit-Document.md`**. Endpoint paket memiliki jalur sendiri dan tetap dicatat sebagai H-03 karena dampaknya langsung pada dokumen paket.
- **CSRF:** `csrfValidation` global berjalan sebelum `authMiddleware` (`src/app.js:175`). Ini adalah **M-01 pada `Audit-Authentication.md`** dan tidak dihitung ulang di sini. Seluruh route tulis paket tetap membutuhkan `X-CSRF-Token`, tetapi binding user pada token CSRF belum efektif.
- **Dependensi:** temuan supply chain yang sama dengan **H-07 pada `Audit-Authentication.md`**. Bagian 9 hanya merangkum paket yang paling relevan dengan Package Document.
- **Group Document:** akses signer grup yang tidak diperiksa ulang saat signing adalah **M-07 pada `Audit-GroupDocument.md`**. Pada paket, jalur ini berubah menjadi K-01 karena package owner dapat menyelesaikan dokumen grup seorang diri.
- **URL gambar tanda tangan:** validasi HTTPS yang longgar dan fetch saat finalisasi sama dengan **M-09 pada `Audit-GroupDocument.md`**. Pada paket tetap dicatat sebagai M-06 karena jalur signing paket memiliki payload sendiri.

---

## 3. Temuan Kritis

### K-01 - Paket dapat dibuat dari dokumen milik pihak lain dan ditandatangani tanpa pemeriksaan akses ulang; alur grup dan soft delete dapat dilewati

**Kategori:** Broken access control / integritas bukti tanda tangan  
**Severitas:** Kritis  
**Komponen:** `src/application/packages/PackageUseCases.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/application/packages/PackageQueryUseCases.js`, `src/domain/DocumentAccessGuard.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `src/repository/prisma/PrismaPackageRepository.js`, `src/workers/signingOutcomeHandlers.js`

**Bukti:**

- `createPackage` mengambil dokumen dengan `documentRepository.findById(docId, userId)` dan hanya memanggil `_verifyAccess` (`PackageUseCases.js:143-150`). Setelah itu satu-satunya pemeriksaan lifecycle adalah `doc.status === "completed"` (`:152`). Tidak ada pemeriksaan `document.userId`, `deletedAt`, `groupId`, `status` pending/finalizing, atau apakah pengguna benar-benar memiliki mandat tanda tangan.
- `_verifyAccess` memakai `DocumentAccessGuard.verifyAccess` (`PackageUploadUseCases.js:141-143`). Guard tersebut mengizinkan:
  - owner (`DocumentAccessGuard.js:21`);
  - siapa pun yang tercatat sebagai `signerRequests` dengan status selain `REJECTED`/`CANCELLED`, termasuk `PENDING` dan `SIGNED` (`:24-29`);
  - personal signer pada versi mana pun (`:31-36`);
  - pemilik paket lama atau signer paket lama (`:49-54`);
  - admin grup, bila `groupMemberRepository` tersedia (`:57-60`).
- Jalur admin grup tidak aktif pada wiring paket karena `PackageUseCases` tidak mengirim `accessGuard`, sehingga `PackageUploadUseCases` membuat `new DocumentAccessGuard()` tanpa `groupMemberRepository` (`PackageUploadUseCases.js:83-84`; `container.js:189-198`). Namun jalur owner, signer grup, personal signer, dan signer paket lama tetap terbuka.
- `PrismaDocumentRepository.findById` memakai `findUnique` tanpa filter `deletedAt` (`PrismaDocumentRepository.js:206-270`), dan `softDeleteMiddleware` tidak memfilter `findUnique` (`softDeleteMiddleware.js:40-60`). Dokumen yang sudah di-soft-delete tetap dapat dimasukkan ke paket.
- `signPackage` hanya memanggil `_getPackageDetails(packageId, userId)` dan memeriksa `pkg.status === "completed"` (`PackageSigningUseCases.js:74-77`). `_getPackageDetails` hanya memastikan paket milik user (`PackageQueryUseCases.js:54-57`; `PrismaPackageRepository.js:201-214`). Tidak ada pemeriksaan ulang terhadap:
  - kepemilikan dokumen;
  - keanggotaan grup saat ini;
  - status signer;
  - `deletedAt` dokumen;
  - `expiresAt`;
  - kesesuaian `currentVersionId` dengan `PackageDocument.docVersionId`.
- Seluruh tanda tangan dibuat dengan `signerId: userId` (`PackageSigningUseCases.js:238-250`; `PackageSigningJobUseCases.js:236-251`). Jadi bukan signer yang ditunjuk dokumen, melainkan pemilik paket, yang muncul sebagai penanda tangan pada setiap dokumen.
- Setelah PDF dibuat, `finalizePackageItemDb` mengubah dokumen menjadi `COMPLETED` dan mengganti `currentVersionId` (`PrismaPackageRepository.js:174-182`; `PackageSigningUseCases.js:301-313`; `signingOutcomeHandlers.js:655-670`). Tidak ada pemeriksaan bahwa dokumen masih `draft` atau bahwa semua signer grup sudah menyetujui.
- Signer grup yang sudah dihapus dari grup masih dapat lolos jika baris `signerRequests` berstatus `SIGNED` belum dibersihkan; `removeMember` hanya membersihkan signer `PENDING` (`GroupMemberUseCases.js:103-113`), dan guard tidak memeriksa keanggotaan saat ini.
- Signer paket lama juga memperoleh akses permanen karena guard melihat relasi `currentVersion.packages[].signatures` atau `package.userId` (`DocumentAccessGuard.js:49-54`), tanpa memfilter status paket, `deletedAt` paket, atau status signature.

**Skenario serangan:**

1. Dokumen grup D dimiliki A dan memiliki signer M berstatus `PENDING`. M juga anggota grup atau mantan anggota yang baris signer-nya masih ada.
2. M memanggil `POST /api/packages` dengan `documentIds: [D]`. Guard mengembalikan sukses karena M adalah signer grup; `createPackage` hanya menolak dokumen `completed`.
3. M memanggil `POST /api/packages/{P}/sign`. `signPackage` hanya memeriksa bahwa P milik M; tidak ada pemeriksaan ulang terhadap D.
4. M menandatangani D sebagai dirinya sendiri, lalu `finalizePackageItemDb` membuat versi baru dan menandai D `COMPLETED`, tanpa persetujuan signer grup lain dan tanpa finalisasi grup.
5. Jika D sudah memiliki versi yang lebih baru, versi lama yang dipakai paket tetap menjadi dasar PDF dan menimpa `currentVersionId` (lihat H-01).
6. Jika M sudah dikeluarkan dari grup tetapi baris signer `SIGNED` masih ada, langkah 2-4 tetap berhasil.

**Dampak:**

- Signer grup dapat menyelesaikan dokumen grup secara sepihak, melewati daftar signer, consent, finalisasi grup, dan notifikasi.
- Pemilik paket dapat menandatangani dokumen milik orang lain sebagai dirinya sendiri, sehingga PDF final memuat penanda tangan yang tidak disetujui pemilik dokumen.
- Mantan anggota atau pihak yang aksesnya sudah dicabut tetap dapat menandatangani selama baris signer lama atau signature paket lama belum dibersihkan.
- Dokumen yang sudah dihapus tetap dapat diproses dan menghasilkan signature baru.
- Bukti tanda tangan menjadi tidak dapat dipercaya: status final, daftar penanda tangan, dan consent tidak mencerminkan persetujuan yang sebenarnya.

**Perbaikan:**

- Batasi pembuatan paket pada dokumen yang dimiliki user (`document.userId === userId`) atau dokumen yang secara eksplisit didelegasikan oleh pemilik dengan mandate record. Jangan memakai hak baca sebagai hak signing.
- Larang dokumen grup, dokumen `PackageItem` milik user lain, dan dokumen yang sudah di-soft-delete masuk ke paket. Minimal tolak `deletedAt != null`, `groupId != null`, dan status selain `draft` kecuali ada alur khusus.
- Di dalam transaksi signing, muat ulang setiap dokumen dan periksa:
  - `document.userId` atau mandate yang sah;
  - `deletedAt === null`;
  - `currentVersionId === PackageDocument.docVersionId`;
  - status dokumen masih dapat ditandatangani;
  - `expiresAt` belum lewat;
  - user masih memiliki akses ke dokumen/grup.
- Jangan izinkan package signing menandai dokumen grup `COMPLETED`. Jika dokumen grup harus ditandatangani lewat paket, arahkan ke workflow grup dan gunakan signature/consent grup, bukan signature pribadi pemilik paket.
- Simpan snapshot otorisasi saat paket dibuat dan revalidasi saat sign; jika berbeda, kembalikan `409 Conflict` dan minta paket dibuat ulang.
- Tambahkan test regresi: signer grup PENDING membuat paket dan sign -> 403; anggota yang dikeluarkan -> 403; dokumen soft-deleted -> 404; signer personal yang bukan pemilik tidak dapat membuat paket untuk dokumen milik orang lain.

**Verifikasi perbaikan:**

```text
1. Buat dokumen grup D milik A dengan signer M berstatus PENDING.
2. Login sebagai M, POST /api/packages dengan documentIds:[D] -> 403.
3. Jika package lama masih ada, POST /api/packages/{P}/sign -> 403.
4. Keluarkan M dari grup, lalu ulangi langkah 2 dan 3 -> 403.
5. Soft delete D, lalu coba masukkan D ke paket -> 404.
6. Pastikan pemilik A tetap dapat membuat paket dari dokumennya sendiri dan menandatanganinya.
```

---

### K-02 - Penghapusan paket menghapus dokumen milik pihak lain, termasuk dokumen final dan dokumen yang dipakai paket lain

**Kategori:** Integritas bukti / penghancuran data lintas pemilik  
**Severitas:** Kritis  
**Komponen:** `src/application/packages/PackageTrashUseCases.js`, `src/application/packages/PackageUseCases.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `src/repository/prisma/PrismaPackageRepository.js`, `prisma/schema.prisma`, `src/cron/cleanupDeletedRecords.js`

**Bukti:**

- `deletePackage` hanya memeriksa bahwa paket milik user (`PackageTrashUseCases.js:45-50`). Setelah itu ia mengulang seluruh `pkg.documents` dan memanggil `documentRepository.deleteById(docId)` tanpa memeriksa:
  - `document.userId` (pemilik dokumen);
  - status (`COMPLETED`, `ARCHIVED`, `FINALIZING`);
  - tipe dokumen (`Group`, `PackageItem`, `General`);
  - apakah dokumen juga dirujuk paket lain;
  - apakah dokumen dihapus sendiri oleh pemiliknya sebelum paket dibuat.
  (`PackageTrashUseCases.js:52-60`)
- Error per dokumen ditelan dengan `logger.warn` (`:57-59`). Paket tetap di-soft-delete (`:62`) walaupun sebagian dokumen gagal dihapus, sehingga state menjadi tidak konsisten.
- `hardDeletePackage` hanya memastikan paket ada di trash dan milik user (`PackageTrashUseCases.js:106-110`). Ia mengumpulkan semua `docVersion.url` dan `auditTrailUrl` (`:112-121`), lalu memanggil `documentRepository.hardDelete` untuk setiap `pd.docVersion.documentId` (`:137-147`), tanpa memeriksa pemilik, status, atau tipe dokumen.
- `documentRepository.hardDelete` menjalankan `DELETE FROM documents` secara langsung (`PrismaDocumentRepository.js:693-701`). Karena relasi memakai cascade, penghapusan ini juga menghapus seluruh `DocumentVersion` (`schema.prisma:220`), `SignaturePersonal` (`:271`), `PackageDocument` (`:355`), dan `PackageSignature` (`:393`).
- `hardDeletePackage` juga menghapus file berdasarkan `url`/`auditTrailUrl` (`PackageTrashUseCases.js:125-131`). Jika file yang sama dipakai paket lain atau versi lain, file tersebut ikut hilang.
- `cleanupDeletedRecords` menghapus permanen semua dokumen dengan `deletedAt` lebih lama dari 30 hari (`cleanupDeletedRecords.js:59-91`) dan semua paket yang sudah di-soft-delete (`:100-125`). Karena `deletePackage` menandai dokumen orang lain sebagai terhapus, cron akan menghapusnya permanen tanpa persetujuan pemilik.
- Tidak ada legal hold, pemeriksaan kepemilikan, atau larangan penghapusan dokumen `COMPLETED` pada jalur paket.

**Skenario serangan:**

1. M adalah signer pada dokumen grup D milik A. M membuat paket P berisi D (lihat K-01).
2. M memanggil `DELETE /api/packages/{P}`. `deletePackage` menandai D sebagai `deletedAt = now`, meskipun D milik A dan mungkin sudah final.
3. M memanggil `DELETE /api/packages/trash/{P}`. `hardDeletePackage` menghapus baris D secara fisik, seluruh versi, signature, dan file terkait.
4. Alternatif tanpa langkah 3: cron menghapus D permanen setelah 30 hari karena `deletedAt` sudah diisi.
5. Jika D juga dirujuk paket lain, paket tersebut kehilangan `PackageDocument`/versi dan tidak dapat ditandatangani atau diverifikasi lagi.

**Dampak:**

- Pemilik paket dapat menghapus dokumen milik orang lain, termasuk dokumen grup yang sudah final dan bukti tanda tangan yang sudah dibuat.
- Dokumen yang dipakai beberapa paket dapat rusak atau hilang untuk semua paket.
- Bukti tanda tangan, audit trail, versi final, dan file fisik dapat hilang permanen tanpa persetujuan pemilik atau admin.
- Soft delete tidak lagi menjadi batas keamanan karena pihak yang hanya memiliki hak baca dapat memicu penghapusan.
- Pemulihan setelah cron berjalan tidak mungkin dilakukan dari aplikasi.

**Perbaikan:**

- Pisahkan lifecycle paket dari lifecycle dokumen. `deletePackage` hanya boleh menghapus/soft-delete baris `SigningPackage` dan relasi `PackageDocument`; jangan menyentuh `Document`.
- Jika produk memang membutuhkan penghapusan dokumen saat paket dihapus, batasi hanya pada dokumen yang:
  - dimiliki user (`document.userId === userId`);
  - bertipe `PackageItem` yang dibuat oleh paket tersebut;
  - tidak dirujuk paket lain;
  - belum `COMPLETED`/`ARCHIVED`.
- Jangan gunakan hard delete dokumen dari endpoint user. Hard delete hanya untuk cron/admin dengan legal hold, audit, dan pemeriksaan referensi.
- Bungkus operasi delete/restore dalam transaksi. Jangan menelan error per dokumen tanpa membatalkan seluruh operasi.
- Tambahkan foreign key/reference check atau query `PackageDocument` lain sebelum menghapus dokumen.
- Tambahkan test regresi: paket berisi dokumen milik user lain tidak dapat menghapus dokumen; paket berisi dokumen `COMPLETED` tidak menghapus dokumen; dokumen yang dipakai dua paket tetap ada setelah satu paket dihapus.

**Verifikasi perbaikan:**

```text
1. Buat paket P milik M yang berisi dokumen D milik A (via celah K-01).
2. DELETE /api/packages/{P} -> D tidak boleh berubah deletedAt.
3. DELETE /api/packages/trash/{P} -> D dan versinya tetap ada.
4. Jalankan cron cleanup -> D tetap ada karena tidak pernah di-soft-delete.
5. Buat paket M berisi dokumen M sendiri bertipe PackageItem, lalu hapus paket -> hanya envelope/PackageItem yang boleh dihapus sesuai kebijakan.
6. Pastikan dokumen COMPLETED/ARCHIVED dan dokumen yang dipakai paket lain tidak pernah dihapus.
```

---

## 4. Temuan Tinggi

### H-01 - Finalisasi paket tidak memeriksa versi aktif; signing paket lama dapat menimpa revisi baru dan status grup

**Kategori:** Integritas data / lifecycle  
**Severitas:** Tinggi  
**Komponen:** `src/repository/prisma/PrismaPackageRepository.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/workers/signingOutcomeHandlers.js`, `prisma/schema.prisma`

**Bukti:**

- `PackageDocument` menyimpan `docVersionId` saat paket dibuat (`PackageUseCases.js:142-163`; `PrismaPackageRepository.js:35-43`). Versi ini tidak diperbarui ketika dokumen mendapat revisi baru di luar paket.
- `_signSinglePackageItem` mengambil `originalVersionId` dari `packageDoc.docVersion.id` (`PackageSigningUseCases.js:224-227`) dan mengirimkannya sebagai `oldVersionId` (`:301-313`). Jalur job juga memakai `item.documentVersionId` dari payload (`signingOutcomeHandlers.js:655-670`).
- `finalizePackageItemDb` mengunci baris dokumen (`PrismaPackageRepository.js:82-93`), lalu membuat versi baru (`:104-125`) dan memindahkan `PackageDocument` hanya jika `docVersionId` masih sama dengan `oldVersionId` (`:132-172`). Pemeriksaan ini bagus untuk mencegah double finalize pada baris paket yang sama.
- Namun langkah terakhir mengubah dokumen secara unconditional:
  - `currentVersion: { connect: { id: newVersion.id } }`
  - `status: DocumentStatus.COMPLETED`
  - `signedFileUrl`
  (`PrismaPackageRepository.js:174-182`)
- Tidak ada pemeriksaan bahwa `document.currentVersionId` masih sama dengan `oldVersionId`. Row lock hanya membuat dua finalisasi berurutan, bukan memastikan versi yang dipakai masih versi aktif.
- Tidak ada pemeriksaan status dokumen. `signPackage` hanya melewati dokumen yang sudah `completed` (`PackageSigningUseCases.js:161-170`; `signingOutcomeHandlers.js:631-639`); dokumen `pending`, `finalizing`, atau dokumen grup yang sedang menunggu signer lain tetap diproses.
- `PackageUseCases.createPackage` menerima dokumen `pending`/`finalizing` karena hanya menolak `completed` (`PackageUseCases.js:147-154`).

**Skenario:**

1. Pemilik membuat paket P dari dokumen D versi v1.
2. D diedit menjadi v2, atau D masuk ke alur grup dan memiliki signer PENDING.
3. Pemilik (atau signer yang memakai celah K-01) menandatangani P.
4. `finalizePackageItemDb` membuat v3 dari v1, lalu menghubungkan D ke v3 dan menandai D `COMPLETED`.
5. Revisi v2 tidak lagi menjadi `currentVersionId`; PDF final berisi konten v1, bukan v2 atau hasil grup.

**Dampak:**

- Revisi terbaru dapat hilang dari tampilan, unduhan, dan verifikasi karena `currentVersionId` dikembalikan ke turunan versi lama.
- Dokumen grup yang sedang berjalan dapat ditandai selesai tanpa signature signer lain; finalisasi grup kemudian gagal atau menghasilkan PDF yang tidak sesuai.
- Dua paket yang berisi dokumen yang sama dapat saling menimpa; paket yang diproses terakhir menentukan isi dokumen.
- Bukti tanda tangan merujuk versi yang tidak lagi menjadi versi aktif, sehingga audit dan verifikasi tidak konsisten.
- Pemulihan membutuhkan restore versi manual dan tidak selalu memulihkan signature/audit trail.

**Perbaikan:**

- Sebelum membuat versi baru, panggil `SELECT ... FOR UPDATE` pada dokumen dan periksa `document.currentVersionId === oldVersionId`.
- Gunakan optimistic concurrency: `updateMany` dengan `where: { id: documentId, currentVersionId: oldVersionId }`; jika `count === 0`, lempar `409 Conflict` dan jangan mengubah status.
- Tolak finalisasi jika dokumen berstatus `finalizing`, `completed`, `archived`, atau `rejected`, dan jika dokumen grup masih memiliki signer PENDING.
- Jangan izinkan package signing mengubah `currentVersionId` dokumen grup; gunakan workflow grup.
- Saat `createPackage`, simpan snapshot `documentVersionId` dan status; saat sign, validasi snapshot tersebut masih sama. Jika berubah, minta pengguna membuat paket baru.
- Tambahkan test: dokumen diedit setelah paket dibuat -> sign harus 409; dokumen grup PENDING -> sign harus 409; dua paket paralel -> hanya satu yang boleh finalize.

**Verifikasi perbaikan:**

```text
1. Buat paket P dari dokumen D v1.
2. Edit D menjadi v2.
3. POST /api/packages/{P}/sign -> 409, D.currentVersionId tetap v2.
4. Buat dokumen grup D2 dengan signer PENDING, masukkan ke paket -> 400/409.
5. Buat dua paket P1/P2 dari D v1, sign bersamaan -> salah satu 409, tidak ada versi yang saling menimpa.
6. Pastikan tidak ada dokumen yang berubah menjadi COMPLETED tanpa alur yang sah.
```

---

### H-02 - Signature paket tidak pernah berstatus SIGNED; state bukti tidak konsisten dan dapat menyesatkan verifikasi

**Kategori:** Integritas bukti tanda tangan / kepatuhan  
**Severitas:** Tinggi  
**Komponen:** `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/repository/prisma/PrismaPackageRepository.js`, `src/workers/signingOutcomeHandlers.js`, `src/repository/prisma/PrismaHistoryRepository.js`, `src/repository/prisma/PrismaDashboardRepository.js`, `src/application/dashboard/queries/GetDashboardSummary.js`, `src/application/verification/VerificationHelper.js`, `prisma/schema.prisma`

**Bukti:**

- Payload `signaturesToCreate` tidak mengisi `status` maupun `signedAt`:
  - sync: `PackageSigningUseCases.js:238-250`;
  - job: `PackageSigningJobUseCases.js:236-251`.
- `createPackageSignatures` memberi default:
  - `d.status = normalizeSignatureStatus(d.status || (d.signedAt ? SIGNED : DRAFT))`;
  - jika `DRAFT`, `signedAt = null`.
  (`PrismaPackageRepository.js:348-353`)
- Schema juga memberi default `DRAFT` (`schema.prisma:388`).
- Setelah PDF berhasil dibuat, satu-satunya update ke signature adalah `accessCode`:
  - sync: `PackageSigningUseCases.js:292-294`;
  - worker: `signingOutcomeHandlers.js:673-678`.
- Tidak ada pemanggilan `updateSignature` dengan `status: SIGNED` atau `signedAt` di seluruh alur paket. `updateSignature` sebenarnya mendukung status tersebut (`PrismaPackageRepository.js:533-539`), tetapi tidak dipakai.
- Daftar paket menghitung `signedCount` dari signature berstatus `SIGNED` (`PrismaPackageRepository.js:480-486`, `:501`). Karena tidak ada baris yang berstatus `SIGNED`, `signedCount` selalu 0.
- History paket memakai `createdAt`, bukan `signedAt`, dan tidak memfilter status (`PrismaHistoryRepository.js:61-83`; `GetUserSigningHistory.js:66-72`).
- Dashboard juga memakai `createdAt` dan memberi label `status: "SIGNED"` (`PrismaDashboardRepository.js:186-205`; `GetDashboardSummary.js:164-176`).
- Verifikasi publik menentukan `verificationStatus: "REGISTERED"` hanya dari ada/tidaknya `storedHash` (`VerificationHelper.js:30-32`, `:70-82`). Baris signature sudah dibuat sebelum job berjalan, sehingga verifikasi dapat menyatakan "terdaftar" walaupun PDF belum selesai atau job gagal.

**Dampak:**

- Database menyatakan signature masih `DRAFT` dan `signedAt` null, sementara paket dan dokumen sudah `completed`. Ini merusak bukti elektronik dan menyulitkan audit.
- `signedCount` selalu 0; UI yang mengandalkan field ini menampilkan paket sebagai belum ditandatangani.
- History dan dashboard menampilkan signature sebagai "SIGNED" berdasarkan waktu pembuatan baris, bukan waktu tanda tangan yang sah. Signature yang gagal atau masih queued tetap tampil sebagai aktivitas tanda tangan.
- Verifikasi publik dapat memberi status "REGISTERED" sebelum finalisasi selesai; jika job gagal, pengguna melihat signature yang tidak pernah menjadi final.
- Laporan kepatuhan (misalnya jumlah dokumen bertanda tangan) tidak dapat dipercaya.

**Perbaikan:**

- Jangan membuat `PackageSignature` dengan status final sebelum PDF berhasil. Gunakan status `PENDING`/`PROCESSING`, lalu ubah menjadi `SIGNED` dan isi `signedAt` dalam transaksi yang sama dengan `finalizePackageItemDb`.
- Untuk jalur job, tandai signature `SIGNED` hanya setelah worker mengembalikan hash/PDF final; jangan pernah menandainya di enqueue.
- Jika finalisasi item gagal, hapus atau tandai `FAILED` signature yang dibuat untuk item tersebut, dan jangan biarkan verifikasi menganggapnya terdaftar.
- Ubah `signedCount` agar menghitung signature final yang benar, dan gunakan `signedAt` di history/dashboard. Jangan memakai `createdAt` sebagai waktu tanda tangan.
- Verifikasi publik harus memeriksa status signature dan status versi dokumen, bukan hanya keberadaan hash.
- Tambahkan test: setelah sign sukses, `status = SIGNED`, `signedAt != null`, `signedCount` benar; jika job gagal, tidak ada signature `SIGNED`/terdaftar.

**Verifikasi perbaikan:**

```text
1. Tandatangani paket dengan mode sync.
2. Query PackageSignature: semua baris harus SIGNED dengan signedAt terisi.
3. GET /api/packages -> signedCount sesuai jumlah dokumen yang selesai.
4. GET /api/history dan dashboard -> waktu aktivitas memakai signedAt.
5. Ubah worker agar gagal di tengah; verifikasi tidak boleh menampilkan signature sebagai REGISTERED.
6. Ulangi untuk mode job dan retry.
```

---

### H-03 - Direct upload paket memercayai hash/ETag dari client dan tidak memvalidasi isi PDF; presigned tidak membatasi tipe/ukuran objek

**Kategori:** Integritas file / validasi input  
**Severitas:** Tinggi  
**Komponen:** `src/application/packages/PackageUploadUseCases.js`, `src/repository/backblaze/BackblazeFileStorage.js`, `src/controllers/packageController.js`, `src/routes/packageRoutes.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `prisma/schema.prisma`

**Bukti:**

- `getBatchPresignedUrls` hanya memeriksa ekstensi `.pdf` (`PackageUploadUseCases.js:297-304`), lalu meneruskan `contentType` dari body request apa adanya (`:310-314`, `:317-322`). Tidak ada validasi bahwa nilainya `application/pdf`.
- `BackblazeFileStorage.getPresignedUploadUrl` hanya menetapkan `ContentType` pada `PutObjectCommand` (`BackblazeFileStorage.js:119-124`). Tidak ada `ContentLength`, `ContentLengthRange`, atau checksum. Client dapat mengunggah objek berukuran besar atau tipe konten lain selama header cocok dengan yang ditandatangani.
- `confirmPackageDirectUpload` hanya:
  - memeriksa `filePath` diawali `documents/{userId}/` (`PackageUploadUseCases.js:360-367`);
  - memanggil `HeadObject` (`:370-379`);
  - memeriksa `contentLength` terhadap batas ukuran (`:381-391`);
  - memakai `doc.hash` dari client atau `fileCheck.etag` (`:393`).
- Tidak ada unduhan ulang objek, perhitungan SHA-256 di server, pemeriksaan magic bytes, MIME, PDF terenkripsi, atau PDF image-only pada jalur confirm. `FileUploadPipeline` yang melakukan pemeriksaan tersebut hanya dipakai pada upload multipart (`PackageUploadUseCases.js:89-91`, `:166`).
- `effectiveHash` dapat berupa ETag yang bukan SHA-256, tetapi disimpan sebagai hash versi dengan `hashAlgorithm` default `SHA-256` (`schema.prisma:208-209`; `PrismaDocumentRepository.js:49-107`). Ini merusak deduplikasi dan verifikasi integritas file asli.
- `filePath` tidak diikat ke sesi presign. User dapat mengonfirmasi objek lama mana pun di prefix `documents/{userId}/`, termasuk file yang diunggah untuk dokumen personal atau percobaan sebelumnya.
- Tidak ada pemeriksaan duplikasi hash dalam satu batch confirm. Client dapat mengonfirmasi objek yang sama beberapa kali dan membuat beberapa `Document`/`PackageItem`.

**Dampak:**

- File non-PDF, PDF berbahaya, PDF terenkripsi, atau PDF image-only dapat didaftarkan sebagai dokumen paket tanpa melewati validasi konten.
- Client dapat mengirim hash palsu atau ETag yang bukan SHA-256, sehingga metadata integritas dan verifikasi file asli tidak valid.
- Penyerang dapat mengunggah objek besar berulang kali melalui presigned URL tanpa konfirmasi, menghabiskan storage dan kuota B2.
- Objek lama yang tidak terkait sesi presign dapat diklaim sebagai dokumen paket.
- Jika file bermasalah diproses worker PDF, terjadi kegagalan worker, konsumsi resource, atau output PDF tidak valid.

**Perbaikan:**

- Batasi presigned PUT dengan `ContentLength`/`ContentLengthRange`, `ContentType: application/pdf`, dan checksum bila provider mendukung.
- Saat confirm, unduh objek (atau salin ke temporary) dan jalankan `FileUploadPipeline.validate`; hitung SHA-256 di server dan bandingkan dengan hash client. Tolak jika berbeda.
- Jangan pernah memakai ETag sebagai SHA-256. Jika ETag dipakai sebagai identitas sementara, simpan pada field terpisah dan jangan set `hashAlgorithm = SHA-256`.
- Tolak objek non-PDF, PDF terenkripsi, dan PDF image-only, sama seperti jalur multipart.
- Ikat `filePath` ke sesi presign: buat record `PendingUpload` dengan user, nonce, expiry, ukuran, dan hash yang diharapkan; confirm hanya boleh memakai record tersebut.
- Tambahkan rate limit, kuota byte, deteksi duplikasi dalam batch, dan cleanup objek orphan.

**Verifikasi perbaikan:**

```text
1. Minta presigned URL dengan contentType text/html -> 400.
2. Upload file non-PDF ke URL tersebut, lalu confirm -> 400.
3. Upload PDF valid tetapi kirim hash acak -> 400, bukan 201.
4. Upload PDF valid dengan hash benar -> 201.
5. Upload objek > batas -> ditolak pada presigned atau confirm.
6. Confirm filePath lama yang bukan dari sesi presign saat ini -> 400.
7. Confirm dua kali objek yang sama dalam satu batch -> ditolak atau dideduplikasi.
```

---

## 5. Temuan Sedang

### M-01 - Soft delete/restore paket mencampur lifecycle dokumen, tidak transaksional, dan menelan error

**Kategori:** Integritas data / lifecycle  
**Severitas:** Sedang  
**Komponen:** `src/application/packages/PackageTrashUseCases.js`, `src/repository/prisma/PrismaPackageRepository.js`, `src/cron/cleanupDeletedRecords.js`

**Bukti:**

- `deletePackage` menghapus dokumen satu per satu di luar transaksi (`PackageTrashUseCases.js:52-60`), menelan error (`:57-59`), lalu tetap menghapus paket (`:62`).
- Jika satu dokumen gagal dihapus, paket tetap hilang dari daftar sementara dokumen tetap aktif. Tidak ada retry atau rekonsiliasi.
- `restorePackage` mengembalikan semua dokumen yang memiliki `deletedAt` di bawah paket, tanpa membedakan:
  - dokumen yang dihapus karena paket ini;
  - dokumen yang sudah dihapus pemiliknya sebelum paket dibuat;
  - dokumen yang dihapus oleh paket lain.
  (`PrismaPackageRepository.js:620-632`)
- Restore memakai raw `UPDATE ... RETURNING *` di dalam `$transaction` (`PrismaPackageRepository.js:609-635`), tetapi tanpa row lock atau pemeriksaan kapasitas/konflik.
- Response restore mengembalikan row mentah snake_case, termasuk `user_id`, `deleted_at`, dan field internal lain (`PackageTrashUseCases.js:87-98`; `packageController.js:322-327`).
- `restoreMyPackage` tidak menulis audit (`PackageTrashUseCases.js:87-99`).
- Cron menghapus permanen dokumen yang di-soft-delete oleh paket setelah 30 hari (`cleanupDeletedRecords.js:59-91`).

**Dampak:**

- Penghapusan paket dapat meninggalkan dokumen aktif tanpa paket atau paket terhapus dengan dokumen yang masih aktif.
- Restore paket dapat menghidupkan kembali dokumen yang sengaja dihapus pemiliknya, sehingga dokumen "muncul kembali" tanpa persetujuan.
- Dua restore/delete bersamaan dapat menghasilkan state yang tidak konsisten.
- Response mentah membocorkan field internal dan melanggar kontrak API.
- Tidak ada jejak siapa yang restore dan kapan.

**Perbaikan:**

- Pisahkan operasi paket dan dokumen; jangan mengubah `Document` saat paket dihapus (lihat K-02).
- Jika tetap diperlukan, simpan relasi eksplisit `PackageDocument.deletedByPackage` atau `packageDeletedAt` agar restore hanya menyentuh dokumen yang dihapus oleh paket tersebut.
- Bungkus delete/restore dalam transaksi, kunci paket, dan periksa referensi paket lain serta status dokumen.
- Kembalikan DTO yang aman, bukan `RETURNING *`.
- Catat audit restore/delete dengan actor, IP, dan alasan.
- Tambahkan test: dokumen yang dihapus mandiri sebelum paket dibuat tidak ikut restore; satu dokumen gagal dihapus membatalkan seluruh operasi.

---

### M-02 - Satu dokumen dapat berada di banyak paket aktif; signing dan penghapusan saling menimpa

**Kategori:** Integritas data / race condition  
**Severitas:** Sedang  
**Komponen:** `src/application/packages/PackageUseCases.js`, `src/repository/prisma/PrismaPackageRepository.js`, `prisma/schema.prisma`

**Bukti:**

- `PackageDocument` hanya memiliki unique `(packageId, docVersionId)` (`schema.prisma:348-358`). Tidak ada unique pada `docVersionId` saja, sehingga versi yang sama dapat dirujuk banyak paket.
- `createPackage` tidak memeriksa apakah `docVersionId` sudah ada di paket aktif lain (`PackageUseCases.js:142-163`).
- `finalizePackageItemDb` memindahkan `PackageDocument` berdasarkan `oldVersionId` milik paket masing-masing (`PrismaPackageRepository.js:132-172`), lalu mengganti `currentVersionId` dokumen secara unconditional (`:174-182`). Dua paket dari versi yang sama dapat saling menimpa.
- `deletePackage` menandai dokumen terhapus tanpa memeriksa paket lain (`PackageTrashUseCases.js:52-60`), sehingga paket kedua kehilangan dokumen aktif.
- File `docVersion.url`/`auditTrailUrl` juga dihapus pada hard delete (`PackageTrashUseCases.js:112-131`), tanpa mengetahui apakah file itu dipakai paket/versi lain.

**Dampak:**

- Paket yang diproses terakhir menentukan isi dokumen; signature dan PDF dari paket lain bisa hilang dari `currentVersionId`.
- Menghapus satu paket dapat membuat paket lain tidak dapat ditandatangani atau diverifikasi.
- Audit trail dan file fisik dapat dihapus saat masih dipakai paket lain.
- Pengguna melihat status paket yang berbeda untuk dokumen yang sama.

**Perbaikan:**

- Tambahkan aturan bisnis dan constraint: satu `DocumentVersion` hanya boleh berada di satu paket aktif, atau gunakan `DocumentVersion` baru untuk setiap paket.
- Jika dokumen boleh dipakai banyak paket, buat versi baru per paket dan jangan pernah mengubah `currentVersionId` secara langsung dari paket; gunakan mekanisme merge/approval.
- Sebelum menghapus dokumen/file, periksa seluruh referensi `PackageDocument`, `DocumentVersion`, dan paket aktif.
- Tambahkan test dua paket dari versi yang sama, signing paralel, dan delete salah satu paket.

---

### M-03 - Rate limit dan job concurrency belum menutup endpoint signing/query; tidak ada satu job aktif per paket

**Kategori:** Abuse / resource exhaustion  
**Severitas:** Sedang  
**Komponen:** `src/routes/packageRoutes.js`, `src/middleware/rateLimitMiddleware.js`, `src/application/packages/PackageSigningJobUseCases.js`, `prisma/schema.prisma`

**Bukti:**

- Hanya upload multipart, presigned, dan confirm yang memakai `packageUploadRateLimiter` (`packageRoutes.js:28`, `:35`, `:41`). Create, list, detail, sign, update, delete, trash, restore, dan hard delete tidak memakai rate limiter (`:21`, `:49`, `:57`, `:64`, `:71`, `:78`, `:87`, `:94`, `:101`).
- `packageUploadRateLimiter` membatasi 10 request/jam per user (`rateLimitMiddleware.js:131-140`). Tidak ada kuota byte; presigned URL tidak memesan ukuran.
- `signPackage` dapat dipanggil berulang dengan `Idempotency-Key` berbeda. `resolveExistingPackageSigningJob` hanya mencari job berdasarkan `(userId, idempotencyKey)` (`PackageSigningJobUseCases.js:100-119`); `enqueuePackageSigningJob` tidak mencari job aktif berdasarkan `packageId`, melainkan langsung meneruskan key ke `enqueueJob` (`:298-368`). Akibatnya key berbeda selalu menjadi job baru untuk paket yang sama.
- `SigningJob` hanya memiliki unique `(userId, idempotencyKey)` (`schema.prisma:567`); tidak ada unique parsial untuk satu job aktif per `packageId`.
- Tidak ada lock di level paket saat sync signing; dua request dengan key berbeda dapat membuat signature dan PDF paralel.
- Endpoint detail/list memuat relasi dokumen dan signature; tidak ada rate limit khusus untuk query berat.

**Dampak:**

- Penyerang dapat membanjiri queue signing dan CPU PDF dengan banyak job untuk paket yang sama.
- Dua job dapat membuat signature ganda dan pekerjaan PDF terbuang; setelah `PackageDocument` dipindahkan job pertama, finalisasi job kedua gagal dan signature-nya menjadi orphan (lihat M-08).
- Storage B2 dapat dipenuhi objek orphan dari presigned URL yang tidak pernah dikonfirmasi.
- Query detail/list berulang dapat membebani database dan Redis.

**Perbaikan:**

- Tambahkan rate limit per user dan per paket pada create, sign, update, delete, restore, dan endpoint baca berat.
- Reservasi kuota byte saat presign; tolak jika melebihi kuota user/paket.
- Tambahkan unique partial index atau advisory lock untuk satu job aktif per `packageId` dan `type = 'package'`. Jika paket sedang diproses, kembalikan job yang ada.
- Tolak sign jika sudah ada job `queued`/`running` untuk paket tersebut.
- Bersihkan objek orphan secara berkala dan batasi jumlah signature per item.
- Tambahkan test paralel dengan dua idempotency key berbeda.

---

### M-04 - Payload signature dan parameter paket tidak divalidasi secara ketat; input invalid menjadi 500 dan dapat membebani PDF engine

**Kategori:** Validasi input / resource exhaustion  
**Severitas:** Sedang  
**Komponen:** `src/controllers/packageController.js`, `src/routes/packageRoutes.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/repository/prisma/PrismaPackageRepository.js`, `prisma/schema.prisma`

**Bukti:**

- `signPackage` controller hanya memastikan `signatures` adalah array tidak kosong (`packageController.js:246-248`). Tidak ada validasi skema per elemen.
- `PackageSigningUseCases` menyalin `pageNumber`, `positionX`, `positionY`, `width`, `height`, `method`, `category`, dan `metadata` mentah ke payload (`PackageSigningUseCases.js:238-250`). Jalur job melakukan hal yang sama (`PackageSigningJobUseCases.js:236-251`, `:261-276`).
- `PrismaPackageRepository.createPackageSignatures` hanya memvalidasi `method` (`PrismaPackageRepository.js:334-346`). Tidak ada validasi:
  - `pageNumber` integer positif dan dalam jumlah halaman PDF;
  - koordinat finite dan berada dalam area halaman;
  - `width`/`height` positif dan masuk akal;
  - jumlah signature per `packageDocId`;
  - `packageDocId` milik paket yang sedang ditandatangani.
- Schema memakai `Int`/`Float` (`schema.prisma:373-377`), sehingga nilai ekstrem dapat diterima jika lolos Prisma.
- `packageId` di route tidak divalidasi UUID (`packageRoutes.js:78`, `:87`, `:94`, `:101`), begitu juga `documentIds` (`packageController.js:41-45`). `documentIds` duplikat diteruskan ke `createMany` dan melanggar unique `(packageId, docVersionId)` (`schema.prisma:358`), lalu menjadi error database 500.
- Tidak ada batas jumlah signature per dokumen; PDF engine dapat menerima ratusan placeholder dalam satu dokumen.

**Dampak:**

- Input invalid menghasilkan 500 dan log noise, bukan 400 yang dapat ditindaklanjuti.
- Koordinat/ukuran ekstrem dapat menyebabkan PDF rusak, konsumsi memori tinggi, atau worker crash.
- Duplikasi `documentIds` menggagalkan pembuatan paket dengan error database 500, bukan 400.
- Penyerang dapat mengirim payload besar untuk membebani validasi dan PDF engine.

**Perbaikan:**

- Definisikan schema validasi (misalnya Zod/Joi) untuk `documentIds`, `packageId`, dan setiap elemen `signatures`.
- Validasi UUID, deduplikasi `documentIds`, batasi panjang array, dan batasi jumlah signature per item.
- Validasi `pageNumber` terhadap `pageCount` PDF, koordinat finite, dan `width`/`height` dalam batas halaman.
- Tolak `packageDocId` yang bukan milik paket.
- Kembalikan 400 dengan detail field, bukan 500.
- Tambahkan test input invalid, duplikat, dan nilai ekstrem.

---

### M-05 - Audit paket tidak lengkap; create/update/upload/confirm/restore tidak tercatat dan audit signing hanya level paket

**Kategori:** Auditability / kepatuhan  
**Severitas:** Sedang  
**Komponen:** `src/application/packages/PackageUseCases.js`, `src/application/packages/PackageUploadUseCases.js`, `src/application/packages/PackageTrashUseCases.js`, `src/application/packages/PackageSigningUseCases.js`, `src/workers/signingOutcomeHandlers.js`, `src/infrastructure/audit/AuditService.js`

**Bukti:**

- `createPackage` tidak memanggil audit (`PackageUseCases.js:131-168`).
- `updatePackage` tidak memanggil audit (`PackageUseCases.js:221-226`).
- `createPackageMultiUpload`, `getBatchPresignedUrls`, dan `confirmPackageDirectUpload` tidak memanggil audit (`PackageUploadUseCases.js:156-278`, `:286-332`, `:342-459`).
- `restoreMyPackage` tidak memanggil audit (`PackageTrashUseCases.js:87-99`).
- Delete dan hard delete memanggil audit, tetapi tanpa `req`, sehingga IP/user agent tidak tercatat (`PackageTrashUseCases.js:64-66`, `:152-154`; `AuditService.js:8`).
- Signing sync mencatat satu entri `SIGN_PACKAGE` untuk seluruh paket (`PackageSigningUseCases.js:200-202`). Worker juga mencatat satu entri level paket (`signingOutcomeHandlers.js:774-786`). Tidak ada audit per dokumen, per signature, atau per perubahan status item.
- Audit worker bersifat best-effort dan error-nya ditelan (`signingOutcomeHandlers.js:775-785`). Tidak ada outbox atau retry.
- Tidak ada audit untuk perubahan `PackageSignature` (status/accessCode) atau untuk kegagalan signing per item.

**Dampak:**

- Tidak ada bukti yang dapat diandalkan untuk menjawab siapa membuat paket, siapa mengunggah, siapa mengubah metadata, siapa me-restore, dan dokumen mana yang gagal.
- Investigasi insiden K-01/K-02/H-01 tidak memiliki jejak yang lengkap.
- Kepatuhan bukti tanda tangan elektronik tidak terpenuhi karena consent dan status signature tidak terhubung ke audit yang utuh.
- Kegagalan audit tidak terdeteksi; sistem dapat tampak patuh padahal log tidak lengkap.

**Perbaikan:**

- Inject dan panggil `auditService` pada seluruh use case paket, termasuk upload, confirm, create, update, restore, dan setiap item signing.
- Catat actor, `requestId`, `packageId`, `documentId`, `signatureId`, versi, consent, IP/user agent, dan hasil (sukses/gagal).
- Untuk operasi destruktif, tulis audit di transaksi yang sama atau gunakan transactional outbox.
- Jangan menelan error audit tanpa alert; minimal catat metrik kegagalan.
- Tambahkan test audit untuk setiap aksi, termasuk kasus gagal.

---

### M-06 - URL gambar tanda tangan tidak diikat ke konten immutable; gambar dapat berubah setelah consent

**Kategori:** Integritas bukti tanda tangan  
**Severitas:** Sedang  
**Komponen:** `src/domain/SignatureValidator.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/infrastructure/pdf/PdfManipulationService.js`, `src/utils/urlValidator.js`

**Bukti:**

- `validateSignatureImageUrl` menerima data URI atau URL HTTPS apa pun (`SignatureValidator.js:29-47`). Untuk URL remote, tidak ada validasi host, hash, atau kepemilikan asset.
- `validateSignatureImageUrl` tidak dipanggil di jalur paket; nilai `signatureImageUrl` dari client langsung disimpan (`PackageSigningUseCases.js:241`; `PackageSigningJobUseCases.js:239`).
- Saat signing, `signatureImageUrl` dari client disimpan apa adanya (`PackageSigningUseCases.js:241`; `PackageSigningJobUseCases.js:239`).
- Jalur job mengirim `signatureImageUrl` ke worker (`PackageSigningJobUseCases.js:261-276`); worker meneruskannya ke PDF engine.
- PDF engine mengambil gambar saat finalisasi, bukan saat consent (`PdfManipulationService.js:44-67`, `:84`). Tidak ada hash atau snapshot yang disimpan.
- Jika fetch gagal, gambar dilewati secara diam-diam (`PdfManipulationService.js:59-61`, `:65`). PDF final dapat dibuat tanpa gambar tanda tangan, sementara metadata menyatakan signature berhasil.
- Host allowlist outbound mencakup penyedia cloud (`urlValidator.js:11-56`); signer dapat menempatkan konten yang dapat diubah pada penyedia yang diizinkan.

**Dampak:**

- Signer dapat menampilkan gambar A saat consent, lalu mengganti isi URL menjadi gambar B sebelum finalisasi. PDF final berisi tanda tangan yang tidak pernah disetujui.
- Jika URL tidak dapat diakses saat finalisasi, tanda tangan visual hilang dari PDF tetapi dokumen tetap dianggap final.
- URL eksternal membuat finalisasi bergantung pada ketersediaan layanan pihak ketiga dan memungkinkan konten berubah di luar kendali aplikasi.
- Non-repudiation melemah karena bukti visual tidak terikat pada konten yang di-hash.

**Perbaikan:**

- Wajibkan upload gambar tanda tangan ke storage aplikasi yang immutable; simpan `storageKey` dan SHA-256 gambar.
- Saat signing, snapshot gambar dan hash; saat finalisasi, fetch berdasarkan storage key dan verifikasi hash.
- Tolak URL eksternal, atau izinkan hanya bucket aplikasi dengan prefix yang dikontrol.
- Jika gambar tidak ditemukan atau hash tidak cocok, gagalkan finalisasi; jangan lewati diam-diam.
- Gunakan signed URL berumur pendek untuk menampilkan gambar.
- Tambahkan test: ganti konten URL antara sign dan finalize -> finalisasi gagal.

---

### M-07 - Idempotency tidak konsisten: create/upload/confirm opsional dan fail-open, sedangkan sign sync mengabaikan key

**Kategori:** Integritas data / reliability  
**Severitas:** Sedang  
**Komponen:** `src/controllers/packageController.js`, `src/routes/packageRoutes.js`, `src/middleware/requireIdempotencyKey.js`, `src/lib/idempotency.js`, `src/application/packages/PackageSigningUseCases.js`

**Bukti:**

- Create, upload, dan confirm memakai `runIdempotentRequest` tanpa `failClosed` (`packageController.js:57-62`, `:101-106`, `:178-183`). Default `failClosed = false` (`idempotency.js:79-121`), sehingga saat Redis tidak siap handler tetap dijalankan tanpa proteksi.
- Tanpa header, `runIdempotentRequest` langsung menjalankan handler (`idempotency.js:88-92`). Route create/upload/confirm tidak memasang `requireIdempotencyKey` (`packageRoutes.js:21`, `:28`, `:41`).
- `signPackage` memakai key hanya pada jalur job (`PackageSigningUseCases.js:80-98`). Jalur sync (`:142-219`) tidak memakai `extras.idempotencyKey` sama sekali, sehingga retry dengan key yang sama tetap memproses ulang.
- `requireIdempotencyKey` memvalidasi format dan mewajibkan header hanya saat `SIGNING_JOB_ENABLED=true`; pada mode sync header bersifat opsional (`requireIdempotencyKey.js:63-88`). Header yang ada diteruskan ke service, tetapi jalur sync tidak memakainya.
- `runIdempotentRequest` menyimpan hasil di Redis selama 24 jam (`idempotency.js:6`, `:168-176`); jika payload berubah, fingerprint menolak, tetapi tidak ada mekanisme untuk membatalkan hasil yang sudah tersimpan.

**Dampak:**

- Retry jaringan dapat membuat paket/dokumen duplikat saat Redis down atau header tidak dikirim.
- Sign sync dapat dijalankan ulang dengan key yang sama, menghasilkan pekerjaan dan signature ganda.
- Perilaku idempotency berbeda antara mode sync dan job, sehingga dokumentasi dan client sulit diprediksi.
- Duplikasi memperbesar risiko M-02/M-08 dan biaya storage.

**Perbaikan:**

- Wajibkan `Idempotency-Key` pada create/upload/confirm/sign, atau setidaknya gunakan `failClosed: true` untuk confirm dan sign.
- Terapkan `runIdempotentRequest` pada seluruh jalur sign, termasuk sync, dengan fingerprint payload yang mencakup `packageId`, item, dan signature.
- Simpan status request (in-flight/selesai/gagal) dan kembalikan hasil yang sama untuk key yang sama.
- Dokumentasikan perilaku saat Redis down dan tambahkan metrik.
- Tambahkan test retry tanpa key, retry dengan key sama, dan Redis down.

---

### M-08 - Tidak ada unique constraint/upsert pada signature paket; duplikasi dan orphan mungkin terjadi

**Kategori:** Integritas data / race condition  
**Severitas:** Sedang  
**Komponen:** `prisma/schema.prisma`, `src/repository/prisma/PrismaPackageRepository.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/application/packages/PackageSigningUseCases.js`

**Bukti:**

- `PackageSignature` hanya memiliki index pada `signerId` dan `packageDocumentId` (`schema.prisma:396-398`). Tidak ada unique `(packageDocumentId, signerId)` atau `(packageDocumentId, signerId, pageNumber, positionX, positionY)`.
- `createPackageSignatures` melakukan insert per baris dalam satu transaksi (`PrismaPackageRepository.js:331-375`) tanpa upsert atau lock pada `PackageDocument`.
- Jalur job membuat seluruh signature sebelum job di-enqueue (`PackageSigningJobUseCases.js:236-256`, `:298-368`). Jika proses crash setelah insert dan sebelum enqueue, baris `DRAFT` menjadi orphan.
- Dua request sign dengan key berbeda dapat membuat signature untuk `PackageDocument` yang sama. Finalize memakai row lock pada dokumen (`PrismaPackageRepository.js:82-93`), tetapi tidak mengunci `PackageDocument` saat signature dibuat.
- Cleanup signature hanya berjalan pada catch block dan bersifat best-effort (`PackageSigningUseCases.js:329-337`; `PackageSigningJobUseCases.js:362-367`).

**Dampak:**

- Baris signature duplikat atau orphan dapat muncul di history/dashboard dan membingungkan verifikasi.
- Jika cleanup gagal, signature untuk percobaan yang gagal tetap ada dan dapat dianggap sah oleh verifikasi (lihat H-02).
- PDF/audit trail dapat merujuk signature yang tidak sesuai dengan hasil final.
- Data bertambah tanpa batas dan sulit direkonsiliasi.

**Perbaikan:**

- Buat signature dan job dalam satu transaksi, atau gunakan status `PENDING` yang jelas dan cleanup terjadwal untuk orphan.
- Tambahkan unique constraint yang sesuai dengan model bisnis (jika satu signature per signer per item) atau idempotency record per `PackageDocument`.
- Gunakan upsert/`createMany` dengan `skipDuplicates` jika duplikasi memang tidak diizinkan.
- Kunci `PackageDocument` saat membuat signature untuk mencegah dua request menulis bersamaan.
- Tambahkan test crash setelah insert, dua request paralel, dan retry.

---

### M-09 - Verifikasi publik paket membocorkan metadata dan access code hanya melindungi signature pertama

**Kategori:** Privasi data / information disclosure  
**Severitas:** Sedang  
**Komponen:** `src/repository/prisma/PrismaPackageRepository.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/application/verification/VerificationHelper.js`, `src/routes/signatureRoutes.js`, `src/application/packages/PackageSigningUseCases.js`, `src/workers/signingOutcomeHandlers.js`

**Bukti:**

- Verifikasi publik tidak memakai autentikasi; hanya rate limit 30 request/menit per IP (`signatureRoutes.js:41-45`).
- `findPackageSignatureById` memuat seluruh scalar `PackageSignature`, termasuk `ipAddress`, `userAgent`, `accessCode`, `consentText`, `signerPublicKey`, dan `signatureImageUrl` (`PrismaPackageRepository.js:382-410`).
- `formatVerificationMetadata` mengembalikan `signerName`, `signerEmail`, `signerIpAddress`, `documentTitle`, `storedFileHash`, dan `originalDocumentUrl` (`VerificationHelper.js:70-82`).
- Pemeriksaan PIN hanya melihat `sig.accessCode` pada signature yang sedang diminta (`VerificationQueryUseCases.js:26-40`). Access code hanya dipasang pada `firstSignatureId`:
  - sync: `PackageSigningUseCases.js:253-254`, `:292-294`;
  - worker: `signingOutcomeHandlers.js:673-678`.
- Signature kedua/ketiga untuk item yang sama tidak memiliki `accessCode`. Jika ID-nya diketahui (misalnya dari log, database, atau endpoint owner), verifikasi dapat membuka metadata tanpa PIN.
- Baris signature dibuat sebelum job selesai, sehingga verifikasi dapat mengembalikan `REGISTERED` berdasarkan hash versi lama walaupun finalisasi belum berhasil (`VerificationHelper.js:30-32`, `:70-82`).

**Dampak:**

- IP address, email, dan URL dokumen dapat terekspos ke pihak yang memegang signature ID.
- Access code tidak konsisten melindungi semua signature dalam satu item.
- Signature yang belum final dapat dianggap terdaftar.
- Endpoint publik menjadi permukaan enumerasi metadata jika ID bocor.

**Perbaikan:**

- Terapkan access code pada seluruh signature dalam satu `PackageDocument`, atau gunakan access code di level `PackageDocument`/versi.
- Jangan kembalikan IP address, user agent, email, access code, public key, atau URL internal pada verifikasi publik. Gunakan DTO minimum.
- Verifikasi hanya boleh sukses jika signature `SIGNED` dan versi dokumen sudah final.
- Gunakan signed URL berumur pendek untuk file asli, bukan URL mentah.
- Tambahkan test verifikasi untuk signature pertama dan kedua, status DRAFT, dan tanpa PIN.

---

## 6. Temuan Rendah

| ID | Temuan | Bukti | Dampak | Perbaikan |
|---|---|---|---|---|
| L-01 | `SigningPackage.expiresAt` dan `Document.expiresAt` tidak ditegakkan | `schema.prisma:178`, `:332`; `PackageSigningUseCases.js:66-137` tidak memeriksa expiry; pencarian di `src` tidak menemukan penggunaan expiry untuk paket | Paket dan dokumen dapat ditandatangani setelah tenggat; klaim masa berlaku tidak dapat diandalkan | Periksa `expiresAt` di create/sign, tolak dengan 410/409, dan tampilkan status expired; tambahkan job/cron untuk transisi status |
| L-02 | Restore paket mengembalikan row mentah snake_case | `PrismaPackageRepository.js:611-616` memakai `RETURNING *`; `PackageTrashUseCases.js:91-98`; `packageController.js:322-327` | Field internal seperti `user_id` dan `deleted_at` bocor; kontrak API tidak konsisten | Kembalikan DTO yang dinormalisasi dan pilih kolom aman |
| L-03 | Response detail/list/trash paket tidak menetapkan `Cache-Control: no-store` | `securityMiddleware.js:26-49` tidak menetapkan `Cache-Control`; `packageController.js:212-234`, `:309-315`; `sendSuccess` tidak menambahkan cache header | Metadata paket dan signature ID dapat tersimpan di cache browser/proxy, terutama di perangkat bersama | Set `Cache-Control: no-store` dan `Pragma: no-cache` untuk response paket |
| L-04 | Metadata paket dapat diubah setelah paket `completed` | `PackageUseCases.js:221-226` tidak memeriksa status; `PrismaPackageRepository.js:553-574` hanya mengubah title/label | Judul/label bukti final dapat diubah setelah selesai, membingungkan audit dan verifikasi | Jadikan paket `completed` immutable atau wajibkan alasan/versi baru dan audit |
| L-05 | `packageId`/`documentIds` tidak divalidasi UUID; duplikat menghasilkan 500 | `packageController.js:41-45`, `:212-217`; `packageRoutes.js:78`, `:87`, `:94`, `:101`; unique `(packageId, docVersionId)` di `schema.prisma:358` | Input invalid menjadi 500 dan log noise; duplikasi menggagalkan create | Validasi UUID, deduplikasi `documentIds`, dan kembalikan 400 sebelum menyentuh database |

---

## 7. Kontrol Keamanan yang Sudah Baik

- **Autentikasi seluruh route:** setiap endpoint paket memakai `authMiddleware` (`packageRoutes.js:21-101`). Verifikasi publik memakai rate limiter (`signatureRoutes.js:41-67`).
- **Otorisasi baca berbasis pemilik:** `findPackageById` memeriksa `signingPackage.userId` sebelum mengambil detail (`PrismaPackageRepository.js:201-214`); `findAllPackages` memfilter `userId` (`:449-457`); `findDeletedPackageById` memfilter `userId` dan `deletedAt` (`:647-660`).
- **Isolasi trash:** daftar trash memfilter `userId` (`PrismaPackageRepository.js:670-696`), dan restore/hard delete memakai lookup owner-scoped (`PackageTrashUseCases.js:87-90`, `:106-110`).
- **Detail paket tidak mengirim PII signature:** `findPackageById` hanya memilih `id`, `signerId`, posisi, method, category, dan `createdAt`; tidak mengirim `signatureImageUrl`, `accessCode`, `ipAddress`, atau `userAgent` (`PrismaPackageRepository.js:223-253`).
- **Batas ukuran dan jumlah dokumen:** maksimal 5 dokumen per paket dan 10 MB per file (`constants.js:21`, `:30`); Multer membatasi array (`uploadMiddleware.js:186-189`); presigned/confirm membatasi jumlah dan ukuran (`PackageUploadUseCases.js:291-293`, `:347-350`, `:381-391`).
- **Upload multipart tervalidasi:** `FileUploadPipeline` memeriksa MIME PDF, magic bytes, PDF terenkripsi, PDF image-only, dan menghitung hash di server (`PackageUploadUseCases.js:89-91`; `FileUploadPipeline.js:54-119`). Duplikasi hash dalam satu batch multipart juga ditolak (`PackageUploadUseCases.js:107-121`).
- **Idempotency tersedia:** create/upload/confirm memakai `runIdempotentRequest` (`packageController.js:57-62`, `:101-106`, `:178-183`), dan sign job memakai key (`PackageSigningUseCases.js:80-98`; `PackageSigningJobUseCases.js:100-119`).
- **Finalisasi item atomik:** `finalizePackageItemDb` memakai transaksi dan row lock (`PrismaPackageRepository.js:86-93`), memeriksa `PackageDocument` berdasarkan `packageId` + `oldVersionId` (`:132-172`), dan mencegah double finalize pada baris paket yang sama.
- **Cleanup signature orphan:** signature yang dibuat untuk job yang kalah race dihapus (`PackageSigningJobUseCases.js:189-199`, `:350-367`); kegagalan PDF juga memicu rollback signature (`PackageSigningUseCases.js:329-337`).
- **Rate limit upload:** endpoint multipart, presigned, dan confirm memakai 10 request/jam per user (`packageRoutes.js:28`, `:35`, `:41`; `rateLimitMiddleware.js:131-140`).
- **Audit sebagian tersedia:** delete, hard delete, dan sign menulis audit (`PackageTrashUseCases.js:64-66`, `:152-154`; `PackageSigningUseCases.js:200-202`; `signingOutcomeHandlers.js:774-786`).
- **Proteksi gambar tanda tangan:** data URI dibatasi sekitar 700 KB (`SignatureValidator.js:17`, `:49-53`), URL remote melewati SSRF allowlist sebelum fetch (`PdfManipulationService.js:50-62`), dan fetch dibatasi ukuran/waktu (`urlValidator.js`).
- **Soft delete paket:** `signingPackage` terdaftar di extension, sehingga `findFirst`/`findMany`/`count` otomatis memfilter `deletedAt` (`softDeleteMiddleware.js:132-165`). Paket yang dihapus tidak muncul di daftar/detail normal.
- **Cache invalidation:** create/update/delete/sign/restore/hard delete menginvalidasi cache daftar paket dan cache dokumen user (`PackageUseCases.js:165`, `:224`; `PackageTrashUseCases.js:68-71`, `:93-96`, `:156-159`; `signingOutcomeHandlers.js:788-789`).

---

## 8. Hasil Pengujian

### 8.1 Unit Test Terarah

Perintah:

```powershell
npx jest --coverage=false --runInBand --forceExit --json --outputFile="$env:TEMP/package-jest.json" __test__/unit/application/packages
```

Hasil:

```text
Test Suites: 2 failed, 6 passed, 8 total
Tests:       4 failed, 112 passed, 116 total
Snapshots:   0 total
```

Rincian per suite:

| Suite | Test | Lulus | Gagal | Penyebab utama |
|---|---:|---:|---:|---|
| `prisma/PrismaPackageRepository.test.js` | 24 | 23 | 1 | Test masih mengharapkan `createManyAndReturn`; repository sekarang memakai `$transaction` dengan `packageSignature.create` per baris |
| `PackageUploadUseCases.test.js` | 16 | 16 | 0 | - |
| `controller/packageController.test.js` | 21 | 21 | 0 | - |
| `PackageSigningJobUseCases.test.js` | 18 | 18 | 0 | - |
| `PackageSigningUseCases.test.js` | 10 | 10 | 0 | - |
| `PackageTrashUseCases.test.js` | 12 | 9 | 3 | Mock mengharapkan `findDeletedPackageById(packageId)` dan pemeriksaan owner eksplisit; kode sekarang mengirim `userId` dan mengandalkan filter repository |
| `PackageUseCases.test.js` | 9 | 9 | 0 | - |
| `PackageQueryUseCases.test.js` | 6 | 6 | 0 | - |

### 8.2 Interpretasi

- Kegagalan di atas berasal dari **stale mock/contract drift**, bukan bukti langsung adanya regresi runtime:
  - repository signature berubah dari `createManyAndReturn` ke transaksi `create`;
  - `restoreMyPackage`/`hardDeletePackage` sekarang memanggil `findDeletedPackageById(packageId, userId)`, dan keamanan BOLA bergantung pada filter `userId` di repository;
  - security test lama mengharapkan pemeriksaan owner eksplisit di service, sedangkan implementasi sekarang mengandalkan query owner-scoped.
- Meskipun demikian, suite yang merah adalah risiko rilis: CI tidak dapat dijadikan gate, dan regresi keamanan baru dapat lolos tanpa terdeteksi.
- Test yang lulus juga tidak membuktikan tidak ada K-01, K-02, H-01, H-02, atau H-03. Tidak ada test untuk:
  - signer grup/personal yang membuat paket dari dokumen orang lain;
  - pencabutan keanggotaan setelah paket dibuat;
  - penghapusan paket yang mengandung dokumen milik orang lain;
  - finalisasi paket lama setelah dokumen mendapat versi baru;
  - status `PackageSignature` setelah signing;
  - direct upload dengan konten non-PDF/hash palsu;
  - dua paket untuk dokumen yang sama;
  - audit setiap aksi paket;
  - expiry dan validasi UUID.

### 8.3 Celah Test

- `PackageUseCases.test.js` menguji create dari dokumen yang dapat diakses, tetapi tidak membedakan owner, signer grup, dan signer personal.
- `PackageSigningUseCases.test.js` menguji sign sebagai pemilik paket, tetapi tidak menguji perubahan akses/versi setelah paket dibuat.
- `PrismaPackageRepository.test.js` menguji finalize, tetapi tidak menguji `currentVersionId` yang sudah berubah.
- Tidak ada test integrasi presigned/confirm dengan B2 mock yang memverifikasi hash server-side.
- Tidak ada test konkurensi dua job/sign request atau dua paket.
- Tidak ada test audit untuk create/update/upload/restore.
- `collectCoverageFrom` di `package.json:88-93` hanya mencakup `src/application/**`, `src/domain/**`, dan `src/controllers/**`; `src/repository/**`, `src/workers/**`, dan `src/infrastructure/**` tidak diukur, padahal banyak logika kunci ada di sana.

---

## 9. Audit Dependensi

Perintah:

```bash
npm audit --omit=dev
```

Ringkasan snapshot:

```text
vulnerabilities: critical 6, high 12, moderate 1, low 0, info 0, total 19
```

Temuan ini **sama dengan H-07 pada `Audit-Authentication.md`** dan tidak diberi ID baru di dokumen ini. Tabel berikut memetakan seluruh paket pada snapshot agar relevansi dengan Package Document terlihat.

| Severity | Paket | Jalur | Perbaikan tersedia |
|---|---|---|---|
| Kritis | `@signpdf/placeholder-pdfkit010` | transitive | Tidak ada |
| Kritis | `@signpdf/placeholder-plain` | direct | Tidak ada |
| Kritis | `crypto-js` | transitive | Tidak ada |
| Kritis | `pdfkit` | transitive | Tidak ada |
| Kritis | `proxy-addr` | transitive | Ya |
| Kritis | `tar` | transitive | Ya |
| Tinggi | `@mapbox/node-pre-gyp` | transitive | Ya |
| Tinggi | `@prisma/config` | transitive | Major upgrade |
| Tinggi | `@signpdf/signer-p12` | direct | Tidak ada |
| Tinggi | `body-parser` | transitive | Ya |
| Tinggi | `canvas` | transitive | Ya |
| Tinggi | `deepmerge-ts` | transitive | Major upgrade |
| Tinggi | `follow-redirects` | transitive | Ya |
| Tinggi | `multer` | direct | Ya |
| Tinggi | `node-forge` | direct | Tidak ada |
| Tinggi | `pdfjs-dist` | direct | Ya |
| Tinggi | `prisma` | direct | Major upgrade |
| Tinggi | `sharp` | direct | Major upgrade |
| Sedang | `ip-address` | transitive | Ya |

Dampak untuk Package Document:

- `@signpdf/*`, `pdfkit`, `pdfjs-dist`, dan `sharp` berada di jalur pembuatan/validasi PDF paket; kerentanan di paket ini dapat memengaruhi finalisasi dan kualitas PDF.
- `multer` berada di jalur upload multipart paket.
- `node-forge` dan `crypto-js` terkait kriptografi/sertifikat.
- `prisma`/`@prisma/config` memengaruhi layer database dan migrasi.
- `tar`, `proxy-addr`, `body-parser`, `follow-redirects`, dan `ip-address` adalah dependensi transitif yang tetap perlu dipantau.

Rekomendasi:

- Upgrade paket yang memiliki fix, terutama `multer`, `pdfjs-dist`, `proxy-addr`, `tar`, dan `body-parser`.
- Isolasi `@signpdf`, `pdfkit`, `pdfjs-dist`, dan `sharp` di worker dengan resource limit, sandbox, dan timeout.
- Jalankan `npm audit` di CI dan review manual untuk paket tanpa fix.
- Jangan mengekspos error parser PDF ke client.

---

## 10. Rencana Remediasi

### P0 - Hari Ini

1. **K-01:** Batasi paket pada dokumen milik user atau mandate eksplisit; recheck akses, `deletedAt`, status, dan versi di dalam transaksi signing. Larang package signing menyelesaikan dokumen grup.
2. **K-02:** Hentikan penghapusan `Document` dari lifecycle paket. Hanya hapus envelope/`PackageDocument`; hard delete dokumen hanya untuk cron/admin dengan ownership, status, referensi, dan legal hold.
3. **H-01:** Periksa `currentVersionId === oldVersionId` dan status dokumen sebelum finalize; gunakan optimistic lock/row lock dan kembalikan 409 jika versi berubah.
4. **H-02:** Set `PackageSignature.status = SIGNED` dan `signedAt` setelah PDF sukses, dalam transaksi finalize; jangan biarkan verifikasi menganggap signature DRAFT sebagai terdaftar.

### P1 - 1-3 Hari

5. **H-03:** Hitung hash server-side saat confirm, validasi isi PDF/magic bytes, batasi presigned dengan ukuran/content type, dan ikat `filePath` ke sesi presign.
6. **M-01:** Pisahkan delete/restore paket dari dokumen; buat restore transaksional dan DTO yang aman.
7. **M-02:** Larang satu versi berada di banyak paket aktif, atau buat versi baru per paket; periksa referensi sebelum menghapus file/dokumen.
8. **M-03:** Rate limit semua endpoint mutasi dan tambahkan satu job aktif per paket.
9. **M-04:** Validasi UUID, deduplikasi `documentIds`, dan schema signature per item.
10. **M-05:** Lengkapi audit create/update/upload/confirm/restore dan audit per item signing.
11. **M-08:** Buat signature/job transaksional dan tambahkan constraint/upsert yang sesuai.

### P2 - 1-2 Minggu

12. **M-06:** Simpan gambar tanda tangan sebagai asset immutable dengan hash; tolak URL eksternal dan gagalkan finalisasi jika gambar hilang/berubah.
13. **M-07:** Wajibkan idempotency pada confirm/sign dan terapkan pada jalur sync; gunakan `failClosed` untuk operasi kritis.
14. **M-09:** Terapkan access code di level item, buat DTO verifikasi minimum, dan hanya verifikasi signature final.
15. **L-01 s.d. L-05:** Tegakkan expiry, DTO restore, `Cache-Control: no-store`, immutable completed package, dan validasi UUID.
16. **Dependensi:** Upgrade paket yang dapat di-fix; isolasi parser PDF/gambar di worker dengan resource limit.
17. **Test/CI:** Perbaiki 4 test stale; tambahkan regression test untuk K-01, K-02, H-01 s.d. H-03, M-02, M-03, dan M-08.

---

## 11. Checklist Verifikasi Perbaikan

| ID | Item verifikasi | Status |
|---|---|---|
| K-01 | Signer grup/personal tidak dapat membuat paket dari dokumen orang lain; sign menolak akses yang sudah dicabut, dokumen soft-deleted, dan dokumen grup | [ ] |
| K-02 | Menghapus paket tidak mengubah `Document`; hard delete tidak menghapus dokumen milik orang lain, dokumen final, atau dokumen yang dipakai paket lain | [ ] |
| H-01 | Sign paket lama setelah dokumen berubah menghasilkan 409; `currentVersionId` tidak pernah mundur; dokumen grup PENDING tidak dapat diselesaikan lewat paket | [ ] |
| H-02 | Semua signature final berstatus `SIGNED`, `signedAt` terisi, `signedCount` benar, dan verifikasi menolak signature DRAFT | [ ] |
| H-03 | Hash dihitung ulang server-side; file non-PDF/terenkripsi/image-only ditolak; presigned dibatasi ukuran/tipe dan terikat sesi | [ ] |
| M-01 | Delete/restore paket transaksional, tidak menghidupkan dokumen yang dihapus mandiri, dan mengembalikan DTO aman | [ ] |
| M-02 | Satu versi tidak berada di banyak paket aktif, atau konflik terdeteksi; delete satu paket tidak merusak paket lain | [ ] |
| M-03 | Semua endpoint mutasi memakai rate limit; hanya satu job aktif per paket; kuota byte ditegakkan | [ ] |
| M-04 | `documentIds`/`packageId`/signature divalidasi; duplikat dan nilai ekstrem menghasilkan 400, bukan 500 | [ ] |
| M-05 | Create/update/upload/confirm/restore/sign tercatat di audit dengan actor, item, versi, dan hasil | [ ] |
| M-06 | Gambar tanda tangan immutable dan ter-hash; URL eksternal ditolak; finalisasi gagal jika gambar hilang/berubah | [ ] |
| M-07 | Confirm/sign memakai idempotency yang konsisten, termasuk jalur sync; Redis down tidak membuat duplikat | [ ] |
| M-08 | Tidak ada signature/job duplikat atau orphan setelah crash/retry; constraint/upsert tersedia | [ ] |
| M-09 | Access code melindungi seluruh signature item; verifikasi publik tidak mengekspos IP/email/URL internal; hanya signature final yang valid | [ ] |
| L-01 | Paket/dokumen expired tidak dapat ditandatangani | [ ] |
| L-02 | Restore mengembalikan DTO yang aman, bukan row mentah | [ ] |
| L-03 | Response paket memiliki `Cache-Control: no-store` | [ ] |
| L-04 | Paket completed tidak dapat diubah tanpa alur/audit khusus | [ ] |
| L-05 | Input UUID/duplikat menghasilkan 400 sebelum database | [ ] |

---

## 12. Batasan Audit

- Ini **bukan penetration test**. Temuan berbasis review statis, unit test yang ada, dan `npm audit`; race condition, soft delete, signing lintas pemilik, direct upload, dan interaksi worker perlu direproduksi di staging.
- Tidak memeriksa data database nyata, konfigurasi bucket B2/lifecycle, Cloudflare, pipeline CI/CD, atau frontend.
- Authentication, Single Document, Group Management, dan Group Document tidak diaudit ulang; temuan yang menyentuhnya di sini hanya yang memakai endpoint/guard/repository/pipeline bersama.
- Signing worker, PDF generation, verifikasi sertifikat, dan sandbox parser tidak dianalisis mendalam.
- Unit test yang gagal tidak diperbaiki dalam audit ini; kegagalan dianalisis sebagai contract drift.
- Nomor baris dapat bergeser setelah perubahan kode.
- Prioritas dapat berubah setelah mempertimbangkan konteks bisnis, retensi legal, dan paparan deployment sebenarnya.
- Tidak ada uji beban atau uji konkurensi nyata terhadap PostgreSQL/B2/Redis.

---

## Lampiran A - Peta File yang Diaudit

| File | Peran |
|---|---|
| `src/routes/packageRoutes.js` | Definisi endpoint paket, middleware, rate limit, dan urutan route |
| `src/controllers/packageController.js` | Validasi request, idempotency, response create/upload/sign/trash |
| `src/application/packages/PackageUseCases.js` | Facade, create/update/delete, wiring sub-use-case |
| `src/application/packages/PackageUploadUseCases.js` | Multipart/direct upload, presigned, confirm, hash, cleanup |
| `src/application/packages/PackageSigningUseCases.js` | Signing sync, item finalization, audit, cleanup |
| `src/application/packages/PackageSigningJobUseCases.js` | Job enqueue, idempotency, pre-create signature, payload |
| `src/application/packages/PackageQueryUseCases.js` | Daftar dan detail paket dengan cache |
| `src/application/packages/PackageTrashUseCases.js` | Soft delete, restore, hard delete |
| `src/application/packages/PackageCache.js` | Cache key dan invalidasi daftar paket |
| `src/repository/prisma/PrismaPackageRepository.js` | Query paket, signature, finalize, soft delete/restore |
| `src/repository/prisma/PrismaDocumentRepository.js` | `findById`, `deleteById`, `hardDelete`, restore |
| `src/repository/prisma/PrismaHistoryRepository.js` | History signature paket |
| `src/repository/prisma/PrismaDashboardRepository.js` | Aktivitas dan paket pending di dashboard |
| `src/application/dashboard/queries/GetDashboardSummary.js` | Normalisasi aktivitas paket |
| `src/application/history/queries/GetUserSigningHistory.js` | Normalisasi history paket |
| `src/domain/DocumentAccessGuard.js` | Guard akses dokumen untuk pembuatan paket |
| `src/domain/SignatureValidator.js` | Validasi format/ukuran gambar tanda tangan |
| `src/infrastructure/upload/FileUploadPipeline.js` | Validasi MIME, magic bytes, PDF, hash server-side |
| `src/infrastructure/storage/StorageCleaner.js` | Safe delete file |
| `src/infrastructure/prisma/softDeleteMiddleware.js` | Prisma extension soft delete |
| `src/infrastructure/pdf/PdfManipulationService.js` | Fetch dan embed gambar signature |
| `src/application/verification/VerificationHelper.js` | Metadata dan hash verifikasi |
| `src/application/verification/VerificationQueryUseCases.js` | Detail verifikasi dan unlock |
| `src/application/verification/VerificationCommandUseCases.js` | Retry/lock access code |
| `src/workers/signingOutcomeHandlers.js` | Outcome finalization paket dan audit |
| `src/cron/cleanupDeletedRecords.js` | Retensi dan hard delete dokumen/paket |
| `src/middleware/rateLimitMiddleware.js` | Rate limit upload paket |
| `src/middleware/uploadMiddleware.js` | Multer, filter MIME, magic bytes |
| `src/middleware/requireIdempotencyKey.js` | Validasi dan kewajiban header idempotency |
| `src/lib/idempotency.js` | Idempotency berbasis Redis |
| `src/container.js` | Wiring dependency paket |
| `src/app.js` | Urutan middleware global/CSRF |
| `prisma/schema.prisma` | Model, relasi, constraint, index, onDelete |
| `src/config/constants.js` | Limit ukuran, jumlah dokumen, versi |

---

## Lampiran B - Peta Endpoint dan Otorisasi

| Method dan path | Middleware | Guard/otorisasi aktual | Risiko terkait |
|---|---|---|---|
| `POST /api/packages` | auth | autentikasi; guard baca dokumen; hanya menolak dokumen completed | K-01, M-03, M-04, M-05, M-07 |
| `POST /api/packages/upload` | auth, package upload rate limit, multer | user; upload pipeline tervalidasi | M-05, M-07 |
| `POST /api/packages/presigned-urls` | auth, package upload rate limit | user; contentType mentah; tanpa batas ukuran | H-03, M-03 |
| `POST /api/packages/confirm-upload` | auth, package upload rate limit | user; prefix path; HeadObject; hash client/ETag | H-03, M-07 |
| `GET /api/packages` | auth | pemilik paket | L-03, M-03 |
| `GET /api/packages/trash` | auth | pemilik paket | L-03, M-03 |
| `POST /api/packages/trash/:packageId/restore` | auth | pemilik paket via lookup owner-scoped | M-01, M-03, M-05 |
| `DELETE /api/packages/trash/:packageId` | auth | pemilik paket; hard delete dokumen turunan | K-02, M-03 |
| `GET /api/packages/:packageId` | auth | pemilik paket | L-03, M-03 |
| `POST /api/packages/:packageId/sign` | auth, idempotency (wajib saat job mode) | pemilik paket; tidak recheck akses/versi dokumen | K-01, H-01, H-02, M-03, M-08 |
| `PUT /api/packages/:packageId` | auth | pemilik paket | L-04, M-03 |
| `DELETE /api/packages/:packageId` | auth | pemilik paket; soft delete semua dokumen | K-02, M-01, M-03 |
| `GET /api/signatures/verify/:signatureId` | verification rate limit | publik | M-09 |
| `POST /api/signatures/verify/:signatureId/unlock` | verification rate limit | publik + access code | M-09 |
| `POST /api/signatures/verify-file` | verification rate limit, multer | publik | M-09 |

Catatan: seluruh route tulis juga terkena `csrfValidation` global di `app.js:175`, tetapi binding user pada CSRF memiliki masalah urutan middleware yang dibahas di `Audit-Authentication.md` M-01. Hanya endpoint upload/presigned/confirm paket yang memakai rate limiter; endpoint sign dan lifecycle tidak.
