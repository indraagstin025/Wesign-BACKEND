# Audit Keamanan Modul Dokumen Tunggal (Single Document) - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Tahap | 2 - Dokumen Tunggal (Single Document) |
| Tanggal audit | 25 Oktober 2026 |
| Status | Selesai (review statis + unit test terarah + audit dependensi) |
| Metode | Pembacaan kode, penelusuran alur route -> controller -> use case -> guard -> repository -> Prisma extension/storage, `npm audit --omit=dev`, dan Jest |
| Cakupan | `documentRoutes`, `documentController`, seluruh use case dokumen, `DocumentAccessGuard`, `DocumentScope`, `PrismaDocumentRepository`, `PrismaVersionRepository`, `PrismaSignatureRepository`, upload middleware/pipeline, `StorageCleaner`, `BackblazeFileStorage`, `fileUtils`, `documentHelpers`, `DocumentError`, konstanta dokumen, `softDeleteMiddleware`, idempotency/cache, schema, cron cleanup, dan container |
| Di luar cakupan | Package Document dan Group Document sebagai modul tersendiri, signing worker secara mendalam, admin, frontend, uji penetrasi dinamis, dan audit konfigurasi cloud/B2 |

> Dokumen ini adalah hasil Tahap 2. Package Document dan Group Document akan diaudit pada tahap berikutnya. Perilaku keduanya hanya dibahas di sini bila memakai endpoint, guard, repository, atau pipeline yang sama dengan Single Document.

---

## 1. Ringkasan Eksekutif

Modul dokumen tunggal sudah memiliki banyak kontrol yang benar: seluruh route memakai `authMiddleware`, ID divalidasi sebagai UUID sebelum menyentuh database, path upload langsung diperiksa agar tetap berada di `documents/{userId}/`, file disajikan lewat signed URL berumur 60 detik, pipeline upload legacy memvalidasi ukuran, magic bytes, PDF terenkripsi, dan PDF image-only, pembuatan versi pertama dan rollback memakai transaksi, serta metadata hanya boleh diubah pemilik.

Namun, batas antara "boleh membaca" dan "boleh mengubah" belum konsisten. Lima prioritas utama:

1. **K-01 - Endpoint versi hanya memeriksa hak baca.** Grup signer, admin grup, dan package signer dapat menghapus versi historis atau melakukan rollback ke V1, sehingga versi bertanda tangan, signature, dan item paket ikut terhapus.
2. **H-01 - Soft delete dapat dilewati lewat `findUnique`.** Dokumen yang sudah dihapus tetap dapat dibaca, diunduh, diubah, ditandatangani, dan dihapus ulang karena middleware soft delete tidak memfilter `findUnique`.
3. **H-02 - Upload langsung melewati validasi integritas.** Jalur presigned/confirm hanya memercayai hash dari client, tidak mengunduh ulang file, tidak memeriksa magic bytes/PDF, dan tidak membatasi ukuran objek pada saat presigned URL dibuat.
4. **H-03 - Bukti tanda tangan dapat dihapus permanen.** Bahkan oleh pemilik yang sah, `deleteVersion` dan rollback dapat menghapus versi bertanda tangan, signature, dan item paket, lalu mengembalikan status dokumen menjadi `pending`.
5. **M-01/M-03/M-07 - Validasi tipe, batas modul, dan audit log belum konsisten.** Tipe `PackageItem`/`Group` dapat dibuat lewat endpoint dokumen tunggal, delete/restore memakai aturan scope yang berbeda, dan aksi restore/update metadata tidak tercatat.

### Matriks Severitas

| Severitas | Jumlah | ID |
|---|---:|---|
| Kritis | 1 | K-01 |
| Tinggi | 3 | H-01, H-02, H-03 |
| Sedang | 9 | M-01 s.d. M-09 |
| Rendah | 7 | L-01 s.d. L-07 |
| **Total temuan** | **20** | |

Catatan: 19 kerentanan dependensi produksi tidak dihitung ulang sebagai temuan baru. Temuan tersebut sudah dicatat sebagai **H-07 pada `Audit-Authentication.md`** dan diringkas pada Bagian 9.

---

## 2. Metodologi dan Cakupan

### 2.1 Pendekatan

- **Static application security testing (manual):** seluruh rantai Single Document dibaca, termasuk pemanggilan lintas layer, guard, repository, Prisma extension, pipeline upload, storage, cron cleanup, dan schema.
- **Analisis otorisasi:** setiap endpoint dipetakan ke guard yang dipakai, lalu dibandingkan dengan operasi yang benar-benar dilakukan.
- **Analisis soft delete:** perilaku `findUnique`, `findFirst`, `findMany`, `count`, `delete`, dan `deleteMany` diperiksa terhadap `softDeleteMiddleware`.
- **Targeted unit test:** menjalankan seluruh test dokumen yang tersedia untuk melihat kondisi awal dan kesesuaian kontrak.
- **Dependency audit:** `npm audit --omit=dev` untuk dependensi produksi.
- **Verifikasi schema:** constraint, index, foreign key, dan `onDelete` diperiksa di `prisma/schema.prisma` karena beberapa asumsi keamanan di kode bergantung pada constraint yang ternyata tidak ada.

### 2.2 Perintah yang Dijalankan

```bash
npx jest --coverage=false --runInBand --forceExit \
  --json --outputFile="$TEMP/digisign-doc-jest.json" \
  __test__/unit/application/documents

npm audit --omit=dev
```

### 2.3 Catatan

- Audit ini **bukan penetration test**. Temuan otorisasi, soft delete, upload, dan race condition perlu direproduksi di staging dengan data nyata.
- Nomor baris mengacu pada working tree saat audit dan dapat bergeser setelah perubahan kode.
- Tidak ada kode sumber yang diubah selama audit ini. Dokumen ini hanya berisi temuan dan rekomendasi.
- Nilai hash, storage key, dan isi file tidak ditampilkan di dokumen ini.

### 2.4 Risiko Bersama dengan Modul Lain

- **CSRF:** `csrfValidation` global berjalan sebelum `authMiddleware` (`src/app.js:175`), sehingga binding user pada token CSRF tidak efektif. Ini adalah **M-01 pada Audit-Authentication** dan tidak dihitung ulang di sini. Dampak dokumenter: route tulis dokumen tetap mewajibkan `X-CSRF-Token`, tetapi penyerang yang memiliki token CSRF miliknya sendiri dapat mencoba memakainya lintas user pada request yang sudah terautentikasi. Perbaikan urutan middleware harus dilakukan di level aplikasi.
- **Dependensi:** temuan supply chain yang sama dengan Authentication H-07. Bagian 9 hanya merangkum paket yang paling relevan dengan dokumen.
- **Group/Package:** `DocumentAccessGuard`, `PrismaDocumentRepository`, `PrismaVersionRepository`, dan upload pipeline dipakai bersama. Temuan yang menyentuh jalur bersama tetap dicatat karena endpoint Single Document adalah permukaan serangannya.

---

## 3. Temuan Kritis

### K-01 - Endpoint versi hanya memeriksa akses baca; signer dapat menghapus versi dan melakukan rollback

**Kategori:** Broken access control / otorisasi operasi destruktif  
**Severitas:** Kritis  
**Komponen:** `src/application/documents/DocumentVersionUseCases.js`, `src/domain/DocumentAccessGuard.js`, `src/application/documents/DocumentUseCases.js`, `src/routes/documentRoutes.js`

**Bukti:**

- `documentRoutes.js:118` dan `documentRoutes.js:125` mendaftarkan `PUT /:documentId/versions/:versionId/use` dan `DELETE /:documentId/versions/:versionId` hanya dengan `authMiddleware`. Tidak ada middleware owner/admin khusus.
- `DocumentVersionUseCases.js:11-14` (`deleteVersion`) memanggil `ctx.getDocumentById(documentId, userId)` lalu `ctx._verifyAccess(...)`.
- `DocumentVersionUseCases.js:61-64` (`useOldVersion`) melakukan pola yang sama.
- `DocumentUseCases.js:137-142` menunjukkan `getDocumentById` hanya memanggil `documentRepository.findById` dan `_verifyAccess`. Tidak ada pemeriksaan owner.
- `DocumentAccessGuard.js:19-60` mendefinisikan `verifyAccess` sebagai izin **baca** dan mengembalikan sukses untuk:
  - owner (`:21`);
  - group signer yang statusnya bukan `REJECTED`/`CANCELLED` (`:24-29`);
  - personal signer (`:32-36`);
  - package owner atau package signer (`:49-54`);
  - admin grup (`:57-60`).
- `DocumentVersionUseCases.js:22-30` hanya menolak penghapusan versi aktif dan versi terakhir. Tidak ada pemeriksaan apakah user adalah owner, apakah dokumen `COMPLETED`/`FINALIZING`, apakah versi memiliki signature, atau apakah versi dipakai paket.
- `DocumentVersionUseCases.js:34` langsung memanggil `versionRepository.deleteById(versionId)` setelah lolos dua pemeriksaan di atas.
- `DocumentVersionUseCases.js:66-79` hanya memastikan target rollback adalah versi tertua (V1), lalu mengirim seluruh versi lain sebagai `removedVersionIds`.
- `PrismaDocumentRepository.js:502-546` menghapus `signaturePersonal` dan seluruh versi yang tidak dipertahankan di dalam satu transaksi, lalu mengubah `currentVersionId`, mengosongkan `signedFileUrl`, dan mengembalikan status menjadi `pending`.
- Foreign key memperluas dampaknya:
  - `prisma/schema.prisma:271` - `SignaturePersonal.documentVersion` memakai `onDelete: Cascade`;
  - `prisma/schema.prisma:313` - `SignatureGroup.documentVersion` memakai `onDelete: Cascade`;
  - `prisma/schema.prisma:355` - `PackageDocument.docVersion` memakai `onDelete: Cascade`;
  - `prisma/schema.prisma:393` - `PackageSignature.packageDocument` memakai `onDelete: Cascade`.
- `PrismaVersionRepository.js:439-452` menyebut `P2003` sebagai perlindungan jika versi masih dipakai paket. Pada schema saat ini relasi tersebut memakai `Cascade`, sehingga penghapusan versi tidak gagal, tetapi justru menghapus `PackageDocument` dan `PackageSignature`.

**Skenario eksploitasi:**

1. User A mengunggah dokumen grup dan mengundang User B sebagai signer. User B menerima `GroupDocumentSigner` dengan status `PENDING`/`SIGNED`.
2. User B memanggil `DELETE /api/documents/{documentId}/versions/{versionId}` untuk versi historis yang bukan versi aktif. `getDocumentById` dan `verifyAccess` lolos karena User B adalah group signer.
3. `deleteVersion` menghapus versi tersebut. Jika versi itu bertanda tangan, `SignaturePersonal`/`SignatureGroup` ikut terhapus karena cascade.
4. Sebagai alternatif, User B memanggil `PUT /api/documents/{documentId}/versions/{v1}/use`. Rollback menghapus semua versi setelah V1, termasuk versi final yang bertanda tangan, lalu mengubah status dokumen menjadi `pending`.
5. Jika dokumen adalah item paket, package signer atau package owner dapat melakukan hal yang sama; `PackageDocument` dan `PackageSignature` ikut terhapus.

**Dampak:**

- Signer yang seharusnya hanya membaca/menandatangani dapat melakukan operasi destruktif setara owner.
- Versi bertanda tangan, signature, audit trail, dan status final dapat hilang. Ini merusak integritas bukti tanda tangan elektronik dan alur finalisasi grup/paket.
- Penghapusan versi dapat menghapus item dari paket aktif tanpa melalui lifecycle paket.
- Audit log hanya mencatat actor dan deskripsi; kerusakan data sudah terjadi sebelum audit ditulis.

**Perbaikan:**

- Pisahkan izin baca dan izin mutasi. Tambahkan policy eksplisit, misalnya `DocumentMutationPolicy.assertCanManageVersions(document, userId)`, yang hanya mengizinkan:
  - owner dokumen personal;
  - uploader atau admin grup untuk dokumen grup, dengan aturan status grup;
  - owner paket untuk item paket, dengan aturan lifecycle paket.
- Jangan memakai `_verifyAccess` untuk operasi destruktif. Gunakan `verifyOwnership` atau policy per scope.
- Untuk dokumen grup, delegasikan operasi versi ke use case Group Document dan panggil `GroupDocumentPolicy`.
- Untuk item paket, tolak operasi versi dari endpoint Single Document; arahkan ke lifecycle paket.
- Tolak `deleteVersion`/rollback jika dokumen `COMPLETED`/`FINALIZING`, jika versi memiliki signature/`signedFileHash`/`auditTrailUrl`, atau jika versi direferensikan paket.
- Tambahkan regression test: group signer, package signer, dan admin grup non-owner harus mendapat 403 pada kedua endpoint.

**Verifikasi perbaikan:**

```text
1. Login sebagai group signer (bukan owner/uploader).
2. DELETE /api/documents/{docId}/versions/{historicalVersionId} -> 403.
3. PUT /api/documents/{docId}/versions/{v1}/use -> 403.
4. Ulangi sebagai package signer pada item paket -> 403.
5. Pastikan jumlah versi, signature, dan PackageDocument tidak berubah.
```

---

## 4. Temuan Tinggi

### H-01 - Soft delete dapat dilewati lewat `findUnique`; dokumen terhapus tetap dapat dibaca dan diubah

**Kategori:** Broken access control / lifecycle data  
**Severitas:** Tinggi  
**Komponen:** `src/repository/prisma/PrismaDocumentRepository.js`, `src/repository/prisma/PrismaVersionRepository.js`, `src/infrastructure/prisma/softDeleteMiddleware.js`, `src/application/documents/DocumentSignatureUseCases.js`

**Bukti:**

- `softDeleteMiddleware.js:8-14` secara eksplisit menyatakan bahwa hanya `findFirst`, `findMany`, dan `count` yang otomatis ditambahi filter `deletedAt: null`; `findUnique` **tidak** difilter.
- `softDeleteMiddleware.js:40-60` hanya mengimplementasikan filter untuk `findFirst`, `findMany`, dan `count` pada model `Document`.
- `PrismaDocumentRepository.js:206-270` (`findById`) memakai `this.prisma.document.findUnique({ where: { id: documentId } })`.
- `PrismaDocumentRepository.js:603-610` (`findByIdSimple`) juga memakai `findUnique`.
- `PrismaVersionRepository.js:242-260` (`findMetadataById`) memakai `documentVersion.findUnique`; model `documentVersion` bahkan tidak memiliki handler soft delete di extension.
- `DocumentUseCases.js:137-142` memakai `findById` untuk seluruh operasi dokumen: detail, file URL, audit trail, history, update metadata, delete, dan operasi versi.
- `DocumentTrashUseCases.js:11-20` memakai `findByIdSimple`; dokumen yang sudah `deletedAt` tetap ditemukan, lalu `deleteById` dapat dipanggil lagi.
- `DocumentSignatureUseCases.js:183-200` memuat versi lewat `versionRepository.findById` dan hanya memeriksa `document.userId === userId`; tidak ada pemeriksaan `document.deletedAt`.
- `PrismaDocumentRepository.js:661-668` (`restore`) dan `:678-686` (`findDeletedById`) justru memakai filter `deletedAt: { not: null }`, sehingga alur trash konsisten, tetapi alur baca normal tidak.

**Dampak:**

- Setelah `DELETE /api/documents/:id`, pemilik dan signer yang masih memiliki akses dapat:
  - membuka detail dokumen (`GET /api/documents/:id`);
  - mengunduh file dan audit trail (`GET /:id/file`, `GET /:id/audit-trail`);
  - melihat riwayat versi (`GET /:id/versions`);
  - mengubah metadata (`PUT /:id`);
  - menghapus ulang dokumen (`DELETE /:id`);
  - menghapus versi atau rollback (`DELETE/PUT /:documentId/versions/...`);
  - menandatangani dokumen jika pemilik (jalur signature).
- Soft delete menjadi tidak bermakna sebagai kontrol retensi/penghapusan. Dokumen yang seharusnya masuk trash tetap tampil sebagai data aktif bagi siapa pun yang mengetahui ID-nya.
- Untuk dokumen grup/paket, signer dan package signer tetap dapat mengakses dokumen yang sudah dihapus pemiliknya.

**Perbaikan:**

- Jangan bergantung pada extension untuk `findUnique`. Tambahkan `deletedAt: null` secara eksplisit pada semua query baca normal, atau ubah ke `findFirst` dengan filter tersebut.
- Buat helper terpusat, misalnya `findActiveDocumentById`, dan gunakan di seluruh use case.
- Untuk versi, filter berdasarkan relasi dokumen: `document: { deletedAt: null }`, atau join eksplisit.
- Tambahkan test regresi: setelah soft delete, seluruh endpoint baca/mutasi selain restore/hard-delete harus 404.
- Audit ulang pemakaian `findUnique` pada model lain yang memakai soft delete (`SignaturePersonal`, `SignatureGroup`, `SigningPackage`).

**Verifikasi perbaikan:**

```text
1. Soft delete dokumen.
2. GET /api/documents/{id} -> 404.
3. GET /api/documents/{id}/file -> 404.
4. PUT /api/documents/{id} -> 404.
5. DELETE /api/documents/{id} -> 404 atau idempotent 204 tanpa efek.
6. DELETE /api/documents/{id}/versions/{vid} -> 404.
```

---

### H-02 - Upload langsung (presigned/confirm) melewati validasi konten dan memercayai hash dari client

**Kategori:** Integritas file / validasi input  
**Severitas:** Tinggi  
**Komponen:** `src/application/documents/DocumentUploadUseCases.js`, `src/repository/backblaze/BackblazeFileStorage.js`, `src/controllers/documentController.js`, `src/routes/documentRoutes.js`

**Bukti:**

- `documentRoutes.js:27` dan `documentRoutes.js:34` membuka `POST /presigned-url` dan `POST /confirm` hanya dengan auth + rate limit upload.
- `DocumentUploadUseCases.js:55-77` (`getPresignedUrl`) hanya memeriksa ekstensi `.pdf` (`:60-63`). `contentType` berasal dari body dan diteruskan apa adanya ke `fileStorage.getPresignedUploadUrl` (`:69-73`).
- `BackblazeFileStorage.js:119-127` membentuk `PutObjectCommand` dengan `ContentType` dari client, tanpa `ContentLength`, tanpa checksum, dan tanpa pembatasan header tambahan.
- `DocumentUploadUseCases.js:99-100` hanya memvalidasi **format** hash SHA-256 (64 karakter hex), bukan kecocokan hash dengan isi file.
- `DocumentUploadUseCases.js:102-116` hanya melakukan `HeadObject` (`checkFileExists`) dan memeriksa `contentLength` setelah objek sudah berada di B2.
- `DocumentUploadUseCases.js:118-130` memakai hash dari client untuk cek duplikasi.
- `DocumentUploadUseCases.js:133-142` menyimpan dokumen tanpa pernah mengunduh ulang objek, menghitung ulang SHA-256, atau menjalankan validasi magic bytes/PDF.
- Jalur upload legacy justru memiliki validasi yang benar di `FileUploadPipeline.js:54-97`: tipe MIME, magic bytes, PDF terenkripsi, PDF image-only, dan ukuran. Jalur presigned tidak memakai pipeline ini.
- Tidak ada mekanisme "pending upload" atau lifecycle cleanup untuk objek yang diunggah tetapi tidak pernah dikonfirmasi. Cron `cleanupDeletedRecords.js` hanya memproses dokumen yang sudah di-soft-delete, bukan objek B2 tanpa row database.

**Dampak:**

- Client dapat mengunggah file apa pun (misalnya HTML, arsip, executable, PDF berbahaya) dengan `Content-Type: application/pdf`, lalu mengonfirmasinya sebagai dokumen. File akan disajikan kembali dengan content type tersebut.
- Hash yang dikirim client dapat dipalsukan. Dampaknya:
  - duplikasi tidak terdeteksi;
  - audit trail/verifikasi hash tidak dapat dipercaya;
  - dua file berbeda dapat dianggap identik.
- Karena presigned PUT tidak membatasi `ContentLength`, user dapat mengunggah objek berukuran sangat besar. Dengan 20 presigned URL per jam dan tanpa kewajiban confirm, bucket dapat dipenuhi objek orphan.
- Validasi PDF (enkripsi, image-only, magic bytes) hanya berlaku pada jalur legacy, sehingga kontrol keamanan bergantung pada jalur upload yang dipilih client.

**Perbaikan:**

- Tambahkan `ContentLength` (mis. 10 MB) dan `ContentType` yang diikat ke signature presigned. Gunakan `ContentLengthRange` atau kebijakan bucket bila tersedia.
- Saat confirm, unduh objek dengan batas ukuran, hitung SHA-256 di server, dan bandingkan dengan hash client. Jika berbeda, hapus objek dan tolak.
- Jalankan validasi yang sama dengan `FileUploadPipeline.validate`: magic bytes, PDF terenkripsi, PDF image-only, dan batas ukuran.
- Catat upload pending (userId, filePath, hash, createdAt, expiry) dan sediakan cron/lifecycle untuk menghapus objek yang tidak dikonfirmasi dalam waktu tertentu.
- Tolak `contentType` selain `application/pdf` dan jangan biarkan client menentukan tipe konten final.
- Untuk file yang sudah dikonfirmasi, pertimbangkan menyimpan hasil validasi server (mis. `validatedHash`, `validatedAt`) agar audit tidak bergantung pada klaim client.

**Verifikasi perbaikan:**

```text
1. Presigned URL dengan fileName .pdf, upload file non-PDF -> confirm harus 400 dan objek dihapus.
2. Confirm dengan hash yang salah -> 400 dan objek dihapus.
3. Confirm dengan hash benar -> 201 dan hash DB == hash hasil hitung server.
4. Upload objek > 10 MB lewat presigned -> ditolak atau tidak dapat di-confirm.
5. Objek yang tidak dikonfirmasi > 24 jam -> terhapus oleh lifecycle/cron.
```

---

### H-03 - Versi bertanda tangan dan bukti signature dapat dihapus permanen tanpa perlindungan immutability

**Kategori:** Integritas bukti / lifecycle dokumen  
**Severitas:** Tinggi  
**Komponen:** `src/application/documents/DocumentVersionUseCases.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `prisma/schema.prisma`

**Bukti:**

- `DocumentVersionUseCases.js:22-30` hanya memeriksa versi aktif dan jumlah versi. Tidak ada pemeriksaan:
  - `document.status === COMPLETED`/`FINALIZING`;
  - versi memiliki `signaturesPersonal`/`signaturesGroup`;
  - versi memiliki `signedFileHash`/`auditTrailUrl`;
  - versi direferensikan `PackageDocument`.
- `DocumentVersionUseCases.js:34` menghapus versi tanpa mempertimbangkan bukti tanda tangan.
- `DocumentVersionUseCases.js:66-79` rollback ke V1 menghapus semua versi setelah V1, termasuk versi final yang bertanda tangan.
- `PrismaDocumentRepository.js:519-525` mengubah status dokumen menjadi `pending` dan mengosongkan `signedFileUrl` walaupun dokumen sebelumnya `COMPLETED`.
- `PrismaDocumentRepository.js:531-543` menghapus `signaturePersonal` dan seluruh versi yang tidak dipertahankan.
- `prisma/schema.prisma:271`, `:313`, `:355`, dan `:393` memakai `onDelete: Cascade`, sehingga signature personal, signature grup, item paket, dan signature paket ikut terhapus saat versi dihapus.
- `DocumentVersionUseCases.js:37-42` hanya membersihkan `version.url`; `auditTrailUrl` tidak ikut dihapus pada `deleteVersion`. Pada rollback, `PrismaDocumentRepository.js:506-515` hanya mengambil `url`, bukan `auditTrailUrl`.
- Tidak ada mekanisme legal hold, retensi versi bertanda tangan, atau soft delete versi. Penghapusan langsung menghapus row.

**Dampak:**

- Bahkan setelah K-01 diperbaiki, pemilik yang sah tetap dapat menghapus versi yang sudah ditandatangani dan seluruh signature-nya. Status dokumen kembali `pending`, sedangkan bukti tanda tangan sudah hilang dari database.
- Jika dokumen adalah bagian paket, penghapusan versi dapat menghapus item paket dan signature paket.
- Audit trail PDF bisa menjadi orphan di storage, atau tetap dapat diakses lewat signed URL cache meskipun row versinya sudah tidak ada (lihat M-05).
- Untuk sistem e-signature yang mengklaim kepatuhan UU ITE/PP 71/2019, hilangnya signature dan versi final tanpa retensi adalah masalah integritas dan kepatuhan, bukan hanya bug fungsional.

**Perbaikan:**

- Jadikan versi bertanda tangan immutable. Tolak `deleteVersion` dan rollback jika ada signature, `signedFileHash`, `auditTrailUrl`, status `COMPLETED`/`FINALIZING`, atau referensi paket.
- Jika produk membutuhkan rollback, buat versi baru dari konten lama (copy-on-write) dan pertahankan seluruh versi lama beserta signature/audit trail.
- Tambahkan status versi (mis. `draft`, `signed`, `archived`) dan retensi minimum. Gunakan soft delete versi + job retensi, bukan hard delete langsung.
- Untuk dokumen grup/paket, hormati `GroupDocumentPolicy` dan lifecycle paket. Jangan biarkan endpoint Single Document menghapus bagian dari alur yang sedang finalisasi.
- Tambahkan audit log immutable untuk setiap permintaan hapus/rollback, termasuk alasan dan snapshot metadata versi.

**Verifikasi perbaikan:**

```text
1. Buat dokumen, tanda tangani, lalu panggil DELETE versi asli/hasil tanda tangan -> 409.
2. Panggil rollback pada dokumen COMPLETED -> 409.
3. Pastikan row SignaturePersonal/SignatureGroup/PackageDocument tidak berubah.
4. Pastikan audit trail dan signed PDF masih dapat diakses sesuai kebijakan retensi.
```

---

## 5. Temuan Sedang

### M-01 - Tipe dokumen tidak divalidasi pada create/confirm; `PackageItem` dan `Group` dapat dibuat lewat endpoint Single Document

**Kategori:** Validasi input / integritas data  
**Severitas:** Sedang  
**Komponen:** `src/controllers/documentController.js`, `src/application/documents/DocumentUploadUseCases.js`, `src/application/documents/DocumentMetadataUseCases.js`, `src/repository/prisma/PrismaDocumentRepository.js`

**Bukti:**

- `documentController.js:52` mengambil `type` dari body dan `:81` meneruskannya ke `createDocument`.
- `documentController.js:113` mengambil `type` dari body dan `:126` meneruskannya ke `confirmDirectUpload`.
- `DocumentUploadUseCases.js:133` dan `:182` memakai `manualType || DOCUMENT_TYPES.GENERAL` tanpa whitelist.
- `DocumentMetadataUseCases.js:42-50` justru memvalidasi `USER_ALLOWED_DOCUMENT_TYPES` untuk update. Whitelist hanya berlaku di satu jalur.
- `constants.js:97-102` hanya mengizinkan `General`, `Contract`, `Invoice`, dan `Certificate` untuk user.
- `PrismaDocumentRepository.js:52-73` melewati pemeriksaan duplikasi hash/judul jika tipe adalah `PackageItem`.
- `DocumentScope.js:58-63` memfilter `type: { not: "PackageItem" }` untuk scope personal, sehingga dokumen `PackageItem` yang dibuat lewat endpoint Single Document tidak muncul di daftar dokumen dan trash personal.
- `DocumentTrashUseCases.js:67-71` dan `:94-98` menolak restore/hard delete untuk `PackageItem`, sehingga dokumen tersebut tidak dapat dipulihkan lewat alur Single Document.

**Dampak:**

- User dapat membuat dokumen "tersembunyi" dengan tipe internal, melewati deduplikasi, dan menyulitkan pemulihan.
- Tipe `Group` dapat dibuat tanpa `groupId`, menciptakan dokumen dengan label grup tetapi bukan dokumen grup yang valid.
- Tipe arbitrer dapat merusak asumsi UI, laporan, dan filter audit.
- Dokumen `PackageItem` yang dibuat manual dapat membuat data paket tidak konsisten atau menahan kuota tanpa terlihat.

**Perbaikan:**

- Validasi `type` terhadap `USER_ALLOWED_DOCUMENT_TYPES` di controller **dan** use case untuk kedua jalur create/confirm.
- Tolak `Group` dan `PackageItem` dari endpoint Single Document; hanya lifecycle Group/Package yang boleh membuat tipe tersebut.
- Tambahkan constraint di database (enum/check) atau mapping eksplisit agar tipe tak dikenal tidak dapat tersimpan.
- Tambahkan test untuk `type=PackageItem`, `type=Group`, dan tipe arbitrer pada create/confirm.

---

### M-02 - Pemeriksaan duplikasi judul/hash tidak race-safe dan mereferensikan index yang tidak ada

**Kategori:** Race condition / integritas data  
**Severitas:** Sedang  
**Komponen:** `src/repository/prisma/PrismaDocumentRepository.js`, `src/application/documents/DocumentUploadUseCases.js`, `prisma/schema.prisma`

**Bukti:**

- `PrismaDocumentRepository.js:49-73` melakukan `findFirst` hash dan judul di dalam transaksi, lalu `create` di `:77-90`. Ini tetap pola check-then-insert; pada isolation default PostgreSQL (READ COMMITTED), dua transaksi paralel dapat sama-sama lolos pengecekan.
- `prisma/schema.prisma:190-198` hanya memiliki index biasa untuk `userId`, `groupId`, `status`, `createdAt`, `deletedAt`, dan `expiresAt`. Tidak ada unique constraint untuk `(userId, title)` atau `(userId, hash)`.
- `prisma/schema.prisma:229` hanya memiliki `@@unique([documentId, hash])`. Constraint ini mencegah hash duplikat dalam satu dokumen, bukan hash duplikat antar dokumen milik user yang sama.
- `PrismaDocumentRepository.js:356-377` (`_throwDomainDuplicateError`) memeriksa nama index `documents_personal_title_unique`, `documents_group_title_unique`, `document_versions_personal_hash_unique`, dan `document_versions_group_hash_unique`. Index dengan nama-nama tersebut tidak ada di schema.
- `DocumentUploadUseCases.js:118-130` dan `:170-180` juga melakukan pre-check di luar transaksi, menambah window race.

**Dampak:**

- Dua upload paralel dengan judul atau isi sama dapat menghasilkan dua dokumen/versi duplikat.
- Aturan bisnis "judul unik per user" dan "hash unik per user" tidak dapat diandalkan.
- `_throwDomainDuplicateError` dapat gagal memetakan P2002 jika constraint baru diberi nama berbeda, sehingga error 500 muncul, bukan 409.
- Duplikasi menyulitkan audit, memengaruhi kuota, dan dapat membingungkan alur tanda tangan.

**Perbaikan:**

- Tambahkan unique constraint yang sesuai di database, misalnya:
  - partial unique index `(user_id, lower(title)) WHERE group_id IS NULL AND deleted_at IS NULL`;
  - unique index untuk hash pada level user, atau tabel dedikasi `user_file_hashes(user_id, hash)`.
- Gunakan `INSERT ... ON CONFLICT` atau tangkap P2002 sebagai satu-satunya sumber kebenaran, bukan check-then-insert.
- Jika tetap memakai transaksi, gunakan isolation `SERIALIZABLE` dengan retry, atau advisory lock per user.
- Perbaiki `_throwDomainDuplicateError` agar mencocokkan nama constraint yang benar-benar ada, dan tambahkan test konkurensi.

---

### M-03 - Delete/restore/update memakai aturan scope yang berbeda; dokumen grup/paket dapat melewati policy lifecycle

**Kategori:** Otorisasi / konsistensi lifecycle  
**Severitas:** Sedang  
**Komponen:** `src/application/documents/DocumentTrashUseCases.js`, `src/application/documents/DocumentMetadataUseCases.js`, `src/domain/GroupDocumentPolicy.js`, `src/application/group-documents/GroupDocumentLifecycleUseCases.js`

**Bukti:**

- `DocumentTrashUseCases.js:11-20` (`deleteDocument`) hanya memeriksa `document.userId === userId`. Tidak ada pemeriksaan `groupId`, tipe `PackageItem`, status `FINALIZING`, atau policy grup/paket.
- `DocumentTrashUseCases.js:38-44` tetap mengirim event `group_document_update` untuk dokumen grup, seolah-olah penghapusan sah secara grup.
- `GroupDocumentPolicy.js:88-100` melarang penghapusan dokumen grup yang sedang `FINALIZING` dan mewajibkan uploader/admin.
- `GroupDocumentLifecycleUseCases.js:310-320` memakai policy tersebut pada jalur Group Document.
- `DocumentTrashUseCases.js:62-71` dan `:89-98` justru menolak restore/hard delete untuk dokumen grup dan `PackageItem`. Jadi delete mengizinkan, tetapi restore/hard delete menolak.
- `DocumentMetadataUseCases.js:31-38` memakai `findPersonalByTitle` untuk mengecek duplikasi judul, termasuk saat dokumen yang diubah adalah dokumen grup. Pengecekan judul grup yang benar ada di `findGroupByTitle` (`PrismaDocumentRepository.js:570-582`), tetapi tidak dipakai di jalur ini.
- `DocumentMetadataUseCases.js:54-56` hanya menginvalidasi cache daftar dokumen user, bukan cache daftar dokumen grup.

**Dampak:**

- Uploader dokumen grup dapat menghapus dokumen saat `FINALIZING` lewat endpoint Single Document, melewati aturan grup.
- Dokumen paket dapat dihapus dari endpoint Single Document tanpa mengubah status paket, meninggalkan paket dengan item yang hilang/ter-soft-delete.
- Setelah dihapus, dokumen grup/paket tidak dapat dipulihkan lewat endpoint Single Document karena restore menolaknya. Pengguna terjebak sampai cron retensi atau alur modul lain.
- Perubahan judul dokumen grup dapat menghasilkan duplikasi karena pengecekan memakai scope personal.
- Cache grup menjadi stale setelah update metadata.

**Perbaikan:**

- Gunakan `scopeFromDocument(document)` untuk memilih policy:
  - personal -> owner;
  - group -> `GroupDocumentPolicy.assertCanDeleteDocument` + use case Group;
  - package item -> policy/lifecycle Package.
- Tolak delete dokumen grup/paket dari endpoint Single Document, atau delegasikan ke use case yang tepat.
- Samakan aturan delete/restore/hard delete untuk semua scope.
- Gunakan `findGroupByTitle` untuk dokumen grup dan invalidasi cache grup yang relevan.
- Tambahkan test untuk delete dokumen grup `FINALIZING` dan item paket aktif.

---

### M-04 - Restore tidak memeriksa konflik judul, tidak transaksional, dan tidak tercatat di audit

**Kategori:** Integritas data / audit  
**Severitas:** Sedang  
**Komponen:** `src/application/documents/DocumentTrashUseCases.js`, `src/repository/prisma/PrismaDocumentRepository.js`

**Bukti:**

- `DocumentTrashUseCases.js:53-78` (`restoreMyDocument`) hanya memeriksa kepemilikan dan menolak group/package, lalu memanggil `restore`.
- Tidak ada pengecekan `findPersonalByTitle` sebelum restore, padahal `updateDocument` melakukannya (`DocumentMetadataUseCases.js:31-38`).
- `PrismaDocumentRepository.js:661-668` menjalankan `$queryRaw UPDATE ... RETURNING *`. Tidak ada transaksi dengan operasi lain, dan hasilnya berupa row mentah (key mengikuti nama kolom database), bukan bentuk model Prisma.
- `DocumentTrashUseCases.js:75` hanya menginvalidasi cache daftar dokumen.
- `AuditAction.RESTORE_DOCUMENT` sudah didefinisikan di `documentConstants.js:19`, tetapi tidak pernah dipakai.
- Tidak ada audit log untuk restore, sehingga riwayat pemulihan dokumen tidak dapat ditelusuri.

**Dampak:**

- Restore dapat menghasilkan dua dokumen dengan judul sama. Jika nanti unique constraint ditambahkan, restore akan gagal dengan P2002 yang tidak ditangani.
- Response restore tidak konsisten dengan response dokumen lain (snake_case vs camelCase), membingungkan client.
- Tidak ada bukti audit siapa memulihkan dokumen dan kapan, yang penting untuk retensi dan investigasi.

**Perbaikan:**

- Sebelum restore, cek konflik judul dengan `findPersonalByTitle(..., { excludeDocumentId })` dan tolak dengan 409 jika ada.
- Bungkus restore dalam transaksi dan gunakan `document.update` dengan `deletedAt: null` (atau `$queryRaw` yang tetap mengembalikan bentuk konsisten), bukan raw SQL tanpa validasi.
- Catat audit `RESTORE_DOCUMENT` dengan `targetType: DOCUMENT`, actor, IP, dan metadata.
- Invalidasi cache daftar dokumen dan cache terkait.
- Tambahkan test restore dengan judul yang sudah dipakai dan test response shape.

---

### M-05 - File cleanup dan invalidasi cache belum lengkap; audit trail dan signature asset dapat menjadi orphan

**Kategori:** Kebersihan data / kontrol akses tidak langsung  
**Severitas:** Sedang  
**Komponen:** `src/application/documents/DocumentVersionUseCases.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `src/application/documents/DocumentTrashUseCases.js`, `src/application/documents/DocumentFileUrlUseCases.js`, `src/cron/cleanupDeletedRecords.js`

**Bukti:**

- `DocumentVersionUseCases.js:37-42` hanya menghapus `version.url`; `version.auditTrailUrl` tidak ikut dihapus.
- `PrismaDocumentRepository.js:506-515` hanya mengambil `{ id, url }` untuk rollback; `auditTrailUrl` tidak dikumpulkan.
- `DocumentTrashUseCases.js:100-106` mengumpulkan `url` dan `auditTrailUrl` untuk hard delete, tetapi `:108-109` secara eksplisit menyatakan signature assets belum ditangani.
- `cleanupDeletedRecords.js:33-48` hanya menghapus `version.url` dan `version.auditTrailUrl`; file signature (`signatureImageUrl`, `storageKey`) tidak dibersihkan.
- `DocumentFileUrlUseCases.js:103-107` menyimpan signed URL audit trail di cache dengan TTL `CacheTTL.AUDIT_URL_SECONDS` (1800 detik) dan signed URL `CacheTTL.SIGNED_URL_SECONDS` (3600 detik).
- Tidak ada pemanggilan invalidasi pattern `signurl:audit:*` di seluruh `src`; `invalidatePattern` hanya dipakai untuk daftar dokumen (`docs:list:*`).
- `deleteVersion` menghapus row DB lebih dulu, lalu file; jika file gagal dihapus, hanya log warning (`DocumentVersionUseCases.js:53-55`) dan file menjadi orphan.

**Dampak:**

- Biaya storage meningkat karena file audit trail dan signature asset tidak pernah dibersihkan.
- File yang terkait versi yang sudah dihapus masih dapat diakses lewat signed URL cache sampai 30-60 menit, meskipun row versi sudah tidak ada.
- Penghapusan permanen tidak benar-benar permanen; sebagian bukti masih tersimpan di storage.
- Orphan file menyulitkan audit retensi dan dapat memuat data sensitif di luar kendali database.

**Perbaikan:**

- Kumpulkan semua asset per versi: `url`, `auditTrailUrl`, `signatureImageUrl`, `storageKey`, dan `signedFileUrl` jika berbeda.
- Hapus file setelah commit DB, dengan retry/outbox; jangan hanya log warning.
- Invalidasi cache `signurl:audit:*` setiap kali versi dihapus/rollback, dan pertimbangkan TTL cache yang lebih pendek dari TTL signed URL.
- Tambahkan cron rekonsiliasi untuk mendeteksi file B2 yang tidak lagi direferensikan database.
- Untuk hard delete, pastikan seluruh asset (termasuk signature) dihapus atau diarsipkan sesuai kebijakan retensi.

---

### M-06 - Cleanup queue tidak pernah diinisialisasi; semua cleanup berjalan inline

**Kategori:** Reliabilitas / denial of service  
**Severitas:** Sedang  
**Komponen:** `src/application/documents/DocumentUseCases.js`, `src/application/documents/DocumentSignatureUseCases.js`, `src/container.js`

**Bukti:**

- `DocumentUseCases.js:19-53` tidak menerima parameter `cleanupQueue` dan tidak pernah menetapkan `this.cleanupQueue`.
- `DocumentUseCases.js:85` memeriksa `this.cleanupQueue`, tetapi nilainya selalu `undefined`.
- `container.js:154-163` membuat `DocumentUseCases` tanpa `cleanupQueue`.
- `DocumentSignatureUseCases.js:25-37` juga tidak menerima `cleanupQueue`, tetapi `:274` memeriksa `this.cleanupQueue`.
- Tidak ada implementasi queue (BullMQ/SQS) di `src`; pencarian `cleanupQueue` hanya menemukan dua use case dan komentar.
- Akibatnya, `_cleanupUploadedFiles` selalu masuk ke jalur inline (`DocumentUseCases.js:101-113`, `DocumentSignatureUseCases.js:287-298`).

**Dampak:**

- Penghapusan versi/dokumen dengan banyak file menahan response sampai semua file dihapus satu per satu.
- Di lingkungan serverless atau container dengan timeout pendek, sebagian file dapat gagal dihapus dan tidak ada retry.
- Komentar kode dan desain "queue tersedia" memberi rasa aman yang salah; tidak ada jaminan cleanup background.
- Operasi cleanup yang lambat dapat dipakai untuk memperlambat request atau memicu timeout.

**Perbaikan:**

- Implementasikan queue yang nyata (BullMQ/SQS/Cloud Tasks) dan inject ke use case, atau hapus cabang dead code dan dokumentasikan bahwa cleanup inline adalah pilihan final.
- Jika tetap inline, batasi jumlah file per request, gunakan timeout, dan catat kegagalan untuk retry.
- Untuk serverless, gunakan outbox/background function; jangan mengandalkan proses request untuk cleanup.
- Tambahkan test yang memastikan cleanupQueue benar-benar dipakai saat tersedia.

---

### M-07 - Audit log dokumen tidak lengkap dan tidak dapat diandalkan untuk investigasi

**Kategori:** Auditabilitas / kepatuhan  
**Severitas:** Sedang  
**Komponen:** `src/application/documents/*`, `src/infrastructure/audit/AuditService.js`, `src/repository/prisma/PrismaAuditLogRepository.js`, `src/config/documentConstants.js`

**Bukti:**

- `documentConstants.js:14-23` mendefinisikan `RESTORE_DOCUMENT`, `UPDATE_DOCUMENT_METADATA`, `DELETE_VERSION`, `ROLLBACK_VERSION`, dan `DELETE_DOCUMENT`.
- `RESTORE_DOCUMENT` dan `UPDATE_DOCUMENT_METADATA` tidak pernah dipakai di `src` (hanya ada di definisi konstanta).
- `DocumentTrashUseCases.js:53-78` (restore) tidak menulis audit log sama sekali.
- `DocumentMetadataUseCases.js:19-58` (update metadata) tidak menulis audit log.
- `DocumentUploadUseCases.js:89-199` (create/confirm) tidak menulis audit log pembuatan dokumen.
- `DocumentVersionUseCases.js:46-52` dan `:95-102` memakai string hardcoded `"DELETE_VERSION"`/`"ROLLBACK_DOCUMENT_VERSION"` dan tidak mengirim `targetType`, `previousData`, atau `newData`.
- `DocumentTrashUseCases.js:26-32` dan `:123-129` juga tidak mengirim `targetType`/snapshot.
- `DocumentSignatureUseCases.js:354-360` hanya mencatat `SIGN_PERSONAL` tanpa `targetType`.
- `AuditService.js:8-22` sebenarnya mendukung `options.targetType`, `previousData`, dan `newData`, tetapi pemanggil dokumen tidak memakainya.
- `PrismaAuditLogRepository.js:14-32` menelan error audit (`catch` lalu `return null`), sehingga kegagalan audit tidak terlihat dan tidak menggagalkan operasi.

**Dampak:**

- Admin tidak dapat memfilter audit berdasarkan `targetType`/`targetId` secara konsisten.
- Tidak ada bukti siapa membuat, memulihkan, atau mengubah metadata dokumen.
- Untuk operasi destruktif, snapshot versi/judul/hash sebelum perubahan tidak tersimpan, sehingga investigasi insiden tidak dapat merekonstruksi keadaan sebelumnya.
- Kegagalan audit tidak terdeteksi; sistem dapat tampak patuh padahal log hilang.

**Perbaikan:**

- Gunakan `AuditAction` dan `AUDIT_TARGET_TYPE` secara konsisten; kirim `targetType: DOCUMENT` atau `DOCUMENT_VERSION`, `previousData`, dan `newData`.
- Catat create, restore, update metadata, delete version, rollback, dan hard delete.
- Untuk operasi destruktif, gunakan pola transactional outbox atau minimal `await` audit sebelum response; jangan menelan error tanpa alert.
- Tambahkan test yang memeriksa field audit untuk setiap aksi.
- Dokumentasikan retensi audit dan akses admin.

---

### M-08 - Rate limit dan kuota belum menutup endpoint baca/mutasi serta kuota penyimpanan

**Kategori:** Abuse / resource exhaustion  
**Severitas:** Sedang  
**Komponen:** `src/routes/documentRoutes.js`, `src/middleware/rateLimitMiddleware.js`, `src/config/constants.js`, `src/application/users/UserQueryUseCases.js`

**Bukti:**

- `documentRoutes.js:20`, `:27`, dan `:34` hanya memasang `documentUploadRateLimiter` pada create, presigned-url, dan confirm.
- Endpoint lain - detail, file, audit trail, history, update, delete, restore, hard delete, delete version, rollback, version file - tidak memiliki rate limit khusus.
- `rateLimitMiddleware.js:115-124` membatasi 20 upload per jam per user.
- `constants.js:42` mendefinisikan `MAX_PERSONAL_DOCS = 200`.
- `UserQueryUseCases.js:120-142` hanya menampilkan kuota dan persentase penggunaan. Tidak ada pemeriksaan `MAX_PERSONAL_DOCS` di `createDocument`/`confirmDirectUpload`.
- Tidak ada kuota total byte per user. Presigned upload juga tidak membatasi ukuran objek (lihat H-02).

**Dampak:**

- Akun yang valid dapat membuat banyak signed URL, membaca, atau memicu operasi versi tanpa batas, memperlambat sistem atau membanjiri log.
- Kuota 200 dokumen hanya informatif; user dapat melewatinya.
- Penyimpanan dapat habis karena upload yang tidak pernah dikonfirmasi atau karena banyak versi.
- Endpoint destruktif tanpa rate limit memperbesar dampak jika akun disalahgunakan.

**Perbaikan:**

- Tegakkan `MAX_PERSONAL_DOCS` secara atomik di dalam transaksi create/confirm.
- Tambahkan kuota byte per user dan per dokumen; hitung dari `DocumentVersion.fileSize` atau metadata storage.
- Pasang rate limit pada endpoint sensitif (delete, version, signed URL) dengan limit yang wajar.
- Gunakan counter Redis atomik dan periodic reconciliation dengan database.
- Tambahkan alert ketika penggunaan kuota mendekati batas.

---

### M-09 - Detail dokumen dan riwayat versi mengekspos metadata internal serta seluruh versi kepada signer

**Kategori:** Information disclosure / least privilege  
**Severitas:** Sedang  
**Komponen:** `src/repository/prisma/PrismaDocumentRepository.js`, `src/repository/prisma/PrismaVersionRepository.js`, `src/application/documents/DocumentFileUrlUseCases.js`, `src/domain/DocumentAccessGuard.js`

**Bukti:**

- `PrismaDocumentRepository.js:206-270` (`findById`) memakai `include`, bukan `select`, sehingga seluruh field scalar `Document` ikut dikembalikan, termasuk `signedFileUrl` dan `signedStorageKey` (`schema.prisma:173-174`).
- `PrismaDocumentRepository.js:241-268` meng-include `currentVersion` secara penuh, termasuk `storageKey`, `hash`, `signedFileHash`, `digitalSignature`, `certificateIssuer`, `certificateSerial`, dan `auditTrailUrl` (`schema.prisma:201-218`).
- `PrismaVersionRepository.js:316-329` mengembalikan `url`, `hash`, `userId`, dan `signedFileHash` untuk setiap versi di history.
- `DocumentFileUrlUseCases.js:63-80` mengizinkan siapa pun yang lolos `getDocumentById` untuk mengambil signed URL versi mana pun, bukan hanya versi aktif.
- `DocumentAccessGuard.js:19-60` memberikan akses tingkat dokumen kepada group signer, personal signer, package owner/signer, dan admin grup. Tidak ada pemisahan antara "boleh melihat versi aktif" dan "boleh melihat seluruh riwayat".

**Dampak:**

- Signer dapat melihat dan mengunduh draft/versi lama yang tidak dimaksudkan untuk mereka, termasuk versi sebelum perubahan sensitif.
- `signedStorageKey` dan path internal B2 terekspos. Walaupun bucket private, ini mempermudah enumerasi dan penyalahgunaan jika ada bug signing.
- Metadata sertifikat dan hash dapat disalahgunakan untuk membingungkan verifikasi atau menyusun serangan sosial.
- Semakin besar payload, semakin besar risiko kebocoran data melalui log, cache, atau client.

**Perbaikan:**

- Buat DTO/select ketat untuk detail dokumen: hanya field yang dibutuhkan UI, tanpa `signedStorageKey`, `storageKey`, `hash` internal, dan metadata sertifikat mentah.
- Untuk signer, batasi history dan file ke versi yang relevan dengan permintaan tanda tangan mereka. Hanya owner/admin yang boleh melihat seluruh riwayat.
- Pisahkan endpoint `history` dan `version file` dengan policy sendiri; jangan hanya memakai akses dokumen.
- Redact `userId`/email signer lain jika tidak diperlukan.
- Tambahkan test yang memastikan signer tidak dapat mengunduh versi lama.

---

## 6. Temuan Rendah

| ID | Temuan | Bukti | Dampak | Perbaikan |
|---|---|---|---|---|
| L-01 | Filter upload menerima DOC/DOCX, tetapi pipeline menolak non-PDF | `uploadMiddleware.js:18-32` menerima `application/msword` dan DOCX; `FileUploadPipeline.js:58-60` hanya mengizinkan `application/pdf` | Pesan error membingungkan; jalur Word tidak pernah berfungsi; permukaan validasi tidak konsisten | Selaraskan filter dengan pipeline (PDF saja) atau implementasikan konversi Word secara eksplisit |
| L-02 | Dead code dan konstanta/import tidak terpakai | `DocumentError.js:21-24` (`UnauthorizedAccess` dengan TODO); `DocumentVersionUseCases.js:1` mengimpor `CommonError` tanpa dipakai; beberapa `AuditAction` tidak pernah dipakai | Kebingungan maintenance; kontrol yang dikira ada ternyata tidak aktif | Hapus dead code atau gunakan; tambahkan lint `no-unused-vars` |
| L-03 | Judul dan kata kunci pencarian tidak memiliki batas panjang | `documentHelpers.js:14-22` hanya trim/non-empty; `documentController.js:59-61`, `:119-121`; `documentController.js:139-141` meneruskan `search` tanpa batas | Judul sangat panjang memenuhi DB/UI; `contains` dengan string besar membebani query | Batasi judul (mis. 255 karakter), search (mis. 100), tolak karakter kontrol |
| L-04 | `Document.expiresAt` tidak pernah ditegakkan | `schema.prisma:178`; pencarian `expiresAt` hanya menemukan auth/invitation, bukan dokumen | Dokumen yang seharusnya kedaluwarsa tetap dapat dibaca/ditandatangani | Periksa `expiresAt` di `getDocumentById`/signing/version; arsipkan atau tolak dengan 410 |
| L-05 | Response signed URL tidak menetapkan `Cache-Control: no-store` | `securityMiddleware.js:26-49` tidak menetapkan `Cache-Control`; response URL di `documentController.js:258-261`, `:276-279`, `:331-332` | Signed URL dapat tersimpan di cache browser/proxy dan dipakai ulang dalam masa berlaku | Set `Cache-Control: no-store` dan `Pragma: no-cache` untuk response yang memuat signed URL/detail sensitif |
| L-06 | Filter `status` tidak divalidasi terhadap enum | `documentController.js:141` mengambil `status` mentah; `PrismaDocumentRepository.js:129` memakainya langsung | Nilai status invalid memicu error Prisma dan response 500, bukan 400 | Validasi terhadap `DocumentStatus`; kembalikan 400 dengan daftar nilai yang valid |
| L-07 | Status signer yang kosong/aneh dianggap valid | `DocumentAccessGuard.js:26-27`: `String(req.status || "").toUpperCase()`; semua status selain `REJECTED`/`CANCELLED` lolos | Row signer dengan status null/invalid (migrasi/data lama) tetap mendapat akses | Whitelist status yang valid (`PENDING`, `SIGNED`); tolak status lain secara default |

---

## 7. Kontrol Keamanan yang Sudah Baik

- **Autentikasi seluruh route:** semua endpoint di `documentRoutes.js:20-132` memakai `authMiddleware`.
- **Validasi UUID sebelum database:** controller memakai `assertUuid` untuk `documentId`/`versionId`, sehingga format liar tidak menyentuh query (mis. `documentController.js:194-195`, `:222-225`, `:237-240`).
- **Pencegahan path traversal:** `fileUtils.js:12-31` memastikan path upload langsung berada di `documents/{userId}/` dan menolak `..`, backslash, serta path absolut.
- **StorageCleaner allowlist:** `StorageCleaner.js:4-20` hanya mengizinkan prefix `signed-documents/`, `documents/`, `images/`, dan `temp/`, serta menolak traversal/absolute path.
- **Signed URL berumur pendek:** `constants.js:108` menetapkan 60 detik untuk view/download; bucket B2 private.
- **Pipeline upload legacy kuat:** `FileUploadPipeline.js:54-97` memeriksa MIME, magic bytes, PDF terenkripsi, PDF image-only, dan ukuran; hash dihitung server (`:111`).
- **Guard menolak signer yang ditolak:** `DocumentAccessGuard.js:24-29` menolak status `REJECTED`/`CANCELLED`, dan test `DocumentSecurityAccess.test.js:103-127` mengujinya.
- **Metadata hanya owner:** `DocumentMetadataUseCases.js:22-27` melakukan double-check `verifyAccess` + `verifyOwnership`; test BOLA metadata ada di `DocumentSecurityAccess.test.js:133-182`.
- **Transaksi pembuatan versi pertama:** `PrismaDocumentRepository.js:51-90` membungkus cek duplikasi + create dokumen + create versi dalam transaksi.
- **Transaksi rollback:** `PrismaDocumentRepository.js:517-550` membungkus update dokumen, hapus signature, dan hapus versi.
- **Row lock nomor versi:** `PrismaVersionRepository.js:25-66` memakai `SELECT ... FOR UPDATE` untuk mengurangi race `versionNumber`.
- **Seleksi ketat pada daftar dokumen:** `PrismaDocumentRepository.js:145-162` hanya memilih field yang dibutuhkan list.
- **Invalidasi cache setelah mutasi:** `DocumentUseCases.js:128-135` dan pemanggil di upload/delete/restore/version metadata.
- **Rate limit upload:** `rateLimitMiddleware.js:115-124` membatasi 20 upload/jam/user.
- **Audit best-effort untuk aksi destruktif:** delete, hard delete, delete version, rollback, dan sign sudah menulis audit (meskipun belum lengkap; lihat M-07).
- **Test keamanan dasar:** IDOR file URL, rejected signer, dan metadata BOLA tercakup di `DocumentSecurityAccess.test.js`.

---

## 8. Hasil Pengujian

### 8.1 Unit Test Terarah

Perintah:

```bash
npx jest --coverage=false --runInBand --forceExit \
  --json --outputFile="$TEMP/digisign-doc-jest.json" \
  __test__/unit/application/documents
```

Hasil:

```text
Test Suites: 6 failed, 6 passed, 12 total
Tests:       19 failed, 106 passed, 125 total
Snapshots:   0 total
```

Rincian per suite:

| Suite | Test | Status | Penyebab utama |
|---|---:|---|---|
| `DocumentUseCases.test.js` | 10 | 1 gagal | Mock mengharapkan `deleteDocument` dengan 2 argumen; facade sekarang mengirim 3 argumen (`req`) |
| `DocumentSignatureUseCases.test.js` | 9 | 2 gagal | Mock `documentRepository` belum menyediakan `withTransaction` |
| `DocumentTrashUseCases.test.js` | 8 | 1 gagal | Mock context belum menyediakan `_cleanupUploadedFiles` |
| `DocumentUploadUseCases.test.js` | 8 | 5 gagal | Test lama memakai hash palsu/pendek atau payload tanpa `hash`; kontrak sekarang mewajibkan SHA-256 hex 64 karakter |
| `DocumentVersionUseCases.test.js` | 8 | 3 gagal | Mock context belum menyediakan `_cleanupUploadedFiles` |
| `DocumentMetadataUseCases.test.js` | 7 | 7 gagal | Mock memakai `_verifyOwnership`; implementasi sekarang mewajibkan `accessGuard.verifyOwnership` |
| `controller/documentController.test.js` | 23 | lulus | - |
| `DocumentSecurityAccess.test.js` | 4 | lulus | - |
| `DocumentQueryUseCases.test.js` | 9 | lulus | - |
| `DocumentFileUrlUseCases.test.js` | 8 | lulus | - |
| `PrismaDocumentRepository.test.js` | 21 | lulus | - |
| `DocumentSignatureJobUseCases.test.js` | 10 | lulus | - |

### 8.2 Interpretasi

- Kegagalan di atas berasal dari **stale mock/contract drift**, bukan bukti langsung adanya regresi runtime:
  - kode sekarang mewajibkan `hash` SHA-256;
  - metadata sekarang memakai `accessGuard.verifyOwnership`;
  - cleanup sekarang memakai `_cleanupUploadedFiles`;
  - signing sekarang membutuhkan `withTransaction`;
  - facade `deleteDocument` sekarang meneruskan `req`.
- Meskipun demikian, suite yang merah adalah risiko rilis: CI tidak dapat dijadikan gate, dan regresi keamanan baru dapat lolos tanpa terdeteksi.
- Test yang lulus juga tidak membuktikan tidak ada K-01/H-01/H-02. Tidak ada test untuk:
  - group signer/package signer pada endpoint versi;
  - akses dokumen setelah soft delete;
  - validasi hash server-side pada confirm direct upload;
  - penghapusan versi bertanda tangan;
  - race duplikasi judul/hash;
  - restore dengan konflik judul;
  - cleanup audit trail/signature asset.

### 8.3 Celah Test

- Tidak ada test otorisasi per-operasi (read vs write) pada `DocumentVersionUseCases`.
- Tidak ada test `findUnique` vs soft delete untuk `Document`/`DocumentVersion`.
- Tidak ada test integrasi presigned/confirm dengan B2 mock yang memverifikasi hash server-side.
- Tidak ada test konkurensi upload.
- Tidak ada test audit log untuk restore/update metadata.
- `DocumentSecurityAccess.test.js` bagus sebagai baseline, tetapi belum mencakup version mutation dan soft delete.
- `collectCoverageFrom` di `package.json` tidak mencakup `src/repository/**` dan `src/infrastructure/**`, padahal banyak logika kunci ada di sana.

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

Temuan ini **sama dengan H-07 pada `Audit-Authentication.md`** dan tidak diberi ID baru di dokumen ini. Tabel berikut hanya memetakan paket yang paling relevan dengan modul dokumen.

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

Catatan untuk modul dokumen:

- `multer`, `sharp`, dan `pdfjs-dist` berada di jalur upload/validasi. Kerentanan pada parser dapat memicu DoS atau RCE tergantung advisory dan konfigurasi.
- `@signpdf/*` dipakai untuk tanda tangan PDF dan tidak memiliki fix. Risiko harus dikompensasi dengan isolasi proses/worker, pembatasan resource, validasi input, dan sandbox.
- `pdfkit`/`crypto-js` juga berada di rantai pembuatan PDF. Tanpa fix, jangan mengeksekusi PDF generation di proses utama dengan privilege tinggi.
- `proxy-addr`, `body-parser`, dan `tar` dapat diperbaiki dengan upgrade rutin.
- `npm audit` adalah snapshot; hasil dapat berubah setelah lockfile diperbarui atau advisory baru terbit.

Rekomendasi: ikuti roadmap dependensi pada Authentication H-07, prioritaskan paket yang dapat di-fix, dan untuk paket tanpa fix gunakan isolasi worker + resource limit + validasi input yang ketat.

---

## 10. Rencana Remediasi

### P0 - Hari Ini

1. **K-01:** Tambahkan policy mutasi versi. Hanya owner/uploader/admin yang sah, dengan aturan scope grup/paket. Tolak group signer dan package signer dari delete/rollback.
2. **H-03:** Blokir delete/rollback untuk dokumen `COMPLETED`/`FINALIZING`, versi bertanda tangan, versi dengan `signedFileHash`/`auditTrailUrl`, dan versi yang direferensikan paket.
3. **H-01:** Tambahkan filter `deletedAt: null` pada semua query baca normal, termasuk `findById`, `findByIdSimple`, dan `findMetadataById` (via relasi dokumen).
4. **H-02:** Batasi presigned PUT dengan `ContentLength`/content type, verifikasi hash di server saat confirm, dan jalankan validasi PDF/magic bytes.

### P1 - 1-3 Hari

5. **M-01:** Validasi `type` di create/confirm dan tolak `Group`/`PackageItem` dari endpoint Single Document.
6. **M-03:** Samakan aturan delete/restore/update untuk personal, group, dan package; delegasikan ke policy masing-masing.
7. **M-02:** Tambahkan unique constraint judul/hash yang sesuai dan tangani P2002 dengan benar.
8. **M-04:** Restore transaksional, cek konflik judul, dan audit log.
9. **M-07:** Lengkapi audit create/restore/update metadata dan field `targetType`/snapshot untuk aksi destruktif.

### P2 - 1-2 Minggu

10. **M-05/M-06:** Implementasikan cleanup queue/outbox, bersihkan audit trail dan signature asset, invalidasi cache signed URL.
11. **M-08:** Tegakkan kuota dokumen/byte dan rate limit endpoint sensitif.
12. **M-09:** Buat DTO ketat untuk detail/history; batasi signer ke versi yang relevan.
13. **L-01 s.d. L-07:** Perbaiki konsistensi filter upload, batas panjang input, `expiresAt`, `Cache-Control`, validasi status, dan whitelist status signer.
14. **Dependensi:** Upgrade paket yang dapat di-fix; isolasi `@signpdf`/`pdfkit`/`pdfjs-dist` di worker dengan resource limit.
15. **Test/CI:** Perbaiki 19 test yang stale; tambahkan regression test untuk K-01, H-01, H-02, H-03, M-02, M-04, dan M-07.

---

## 11. Checklist Verifikasi Perbaikan

| ID | Item verifikasi | Status |
|---|---|---|
| K-01 | Group signer/package signer mendapat 403 pada delete/rollback versi; hanya owner/admin sah yang dapat | [ ] |
| H-01 | Dokumen soft-deleted menghasilkan 404 pada detail/file/history/update/delete/version/sign | [ ] |
| H-02 | Hash dihitung ulang server-side; file non-PDF ditolak; objek > batas ditolak; orphan dibersihkan | [ ] |
| H-03 | Versi bertanda tangan/COMPLETED tidak dapat dihapus atau di-rollback; signature tetap utuh | [ ] |
| M-01 | `type` divalidasi pada create/confirm; `Group`/`PackageItem` ditolak dari endpoint Single Document | [ ] |
| M-02 | Dua upload paralel dengan judul/hash sama menghasilkan satu dokumen atau 409 | [ ] |
| M-03 | Delete/restore/update dokumen grup mengikuti `GroupDocumentPolicy`; item paket mengikuti lifecycle paket | [ ] |
| M-04 | Restore menolak konflik judul, berjalan transaksional, dan tercatat di audit | [ ] |
| M-05 | Audit trail dan signature asset dibersihkan; cache `signurl:audit:*` diinvalidasi | [ ] |
| M-06 | Cleanup queue benar-benar terpasang atau dead code dihapus; kegagalan tercatat untuk retry | [ ] |
| M-07 | Create/restore/update metadata/delete/rollback memiliki audit lengkap dengan `targetType` dan snapshot | [ ] |
| M-08 | Kuota 200 dokumen dan kuota byte ditegakkan; endpoint sensitif memiliki rate limit | [ ] |
| M-09 | Signer tidak dapat melihat seluruh history/versi lama; `signedStorageKey` dan hash internal tidak terekspos | [ ] |
| L-01 | Filter upload dan pipeline menerima format yang sama | [ ] |
| L-02 | Tidak ada dead code/konstanta audit yang tidak terpakai | [ ] |
| L-03 | Judul/search memiliki batas panjang dan validasi karakter | [ ] |
| L-04 | `expiresAt` ditegakkan pada baca dan tanda tangan | [ ] |
| L-05 | Response signed URL memiliki `Cache-Control: no-store` | [ ] |
| L-06 | Status filter invalid menghasilkan 400, bukan 500 | [ ] |
| L-07 | Hanya status signer `PENDING`/`SIGNED` yang dianggap valid | [ ] |

---

## 12. Batasan Audit

- Ini **bukan penetration test**. Temuan berbasis review statis, unit test yang ada, dan `npm audit`; race condition, soft delete, dan bypass upload perlu direproduksi di staging.
- Tidak memeriksa data database nyata, konfigurasi bucket B2/lifecycle, Cloudflare, pipeline CI/CD, atau frontend.
- Package Document dan Group Document tidak diaudit menyeluruh; temuan yang menyentuhnya di sini hanya yang memakai endpoint/guard/repository/pipeline bersama.
- Signing worker, PDF generation, dan verifikasi sertifikat tidak dianalisis mendalam.
- Unit test yang gagal tidak diperbaiki dalam audit ini; kegagalan dianalisis sebagai contract drift.
- Nomor baris dapat bergeser setelah perubahan kode.
- Prioritas dapat berubah setelah mempertimbangkan konteks bisnis, retensi legal, dan paparan deployment sebenarnya.

---

## Lampiran A - Peta File yang Diaudit

| File | Peran |
|---|---|
| `src/routes/documentRoutes.js` | Definisi endpoint dan urutan middleware |
| `src/controllers/documentController.js` | Validasi request, idempotency, response |
| `src/application/documents/DocumentUseCases.js` | Facade, context helper, cleanup, access helper |
| `src/application/documents/DocumentUploadUseCases.js` | Upload legacy, presigned URL, confirm direct upload |
| `src/application/documents/DocumentQueryUseCases.js` | Daftar dokumen dan history |
| `src/application/documents/DocumentMetadataUseCases.js` | Update judul/tipe |
| `src/application/documents/DocumentVersionUseCases.js` | Delete versi dan rollback |
| `src/application/documents/DocumentTrashUseCases.js` | Soft delete, restore, hard delete |
| `src/application/documents/DocumentFileUrlUseCases.js` | Signed URL file, versi, audit trail |
| `src/application/documents/DocumentSignatureUseCases.js` | Signing personal dan persist versi |
| `src/domain/DocumentAccessGuard.js` | Guard baca/owner |
| `src/domain/DocumentScope.js` | Definisi scope personal/group/package |
| `src/domain/GroupDocumentPolicy.js` | Policy grup (referensi bersama) |
| `src/repository/prisma/PrismaDocumentRepository.js` | Query dokumen, create, rollback, trash |
| `src/repository/prisma/PrismaVersionRepository.js` | Query versi, lock, history, delete |
| `src/repository/prisma/PrismaSignatureRepository.js` | Query signature (bagian yang dipakai) |
| `src/repository/backblaze/BackblazeFileStorage.js` | Presigned PUT, HeadObject, signed URL, delete |
| `src/infrastructure/upload/FileUploadPipeline.js` | Validasi upload legacy |
| `src/infrastructure/storage/StorageCleaner.js` | Safe delete storage |
| `src/infrastructure/prisma/softDeleteMiddleware.js` | Prisma extension soft delete |
| `src/infrastructure/audit/AuditService.js` | Penulisan audit log |
| `src/repository/prisma/PrismaAuditLogRepository.js` | Implementasi audit log |
| `src/middleware/uploadMiddleware.js` | Multer, filter MIME, limit ukuran |
| `src/middleware/rateLimitMiddleware.js` | Rate limit upload |
| `src/utils/fileUtils.js` | Path validation dan sanitasi filename |
| `src/utils/documentHelpers.js` | Normalisasi judul |
| `src/utils/validationUtils.js` | UUID dan pagination |
| `src/utils/cacheKeys.js` | Cache key daftar dokumen |
| `src/lib/idempotency.js` | Idempotency create |
| `src/errors/DocumentError.js` | Error domain dokumen |
| `src/config/constants.js` | Limit, tipe, signed URL TTL |
| `src/config/documentConstants.js` | Status, audit action, cache TTL |
| `src/container.js` | Wiring dependency |
| `src/cron/cleanupDeletedRecords.js` | Cleanup retensi |
| `prisma/schema.prisma` | Model, relasi, constraint, index |
| `src/app.js` | Urutan middleware global/CSRF |

---

## Lampiran B - Peta Endpoint dan Otorisasi

| Method dan path | Middleware | Guard/otorisasi aktual | Risiko terkait |
|---|---|---|---|
| `POST /api/documents` | auth, upload rate limit, multer | auth + owner implisit | M-01, M-02, M-08 |
| `POST /api/documents/presigned-url` | auth, upload rate limit | auth | H-02, M-08 |
| `POST /api/documents/confirm` | auth, upload rate limit | auth | H-02, M-01, M-02 |
| `GET /api/documents` | auth | scope personal | - |
| `GET /api/documents/types` | auth | auth | - |
| `GET /api/documents/trash` | auth | scope personal | M-01 |
| `POST /api/documents/trash/:documentId/restore` | auth | owner, tolak group/package | M-04, M-03 |
| `DELETE /api/documents/trash/:documentId` | auth | owner, tolak group/package | M-05, M-03 |
| `GET /api/documents/:documentId/versions` | auth | `verifyAccess` | H-01, M-09 |
| `GET /api/documents/:documentId/file` | auth | `verifyAccess` | H-01, L-05 |
| `GET /api/documents/:documentId/audit-trail` | auth | `verifyAccess` | H-01, M-05, L-05 |
| `GET /api/documents/:id` | auth | `verifyAccess` | H-01, M-09 |
| `PUT /api/documents/:id` | auth | `verifyAccess` + `verifyOwnership` | M-03, M-07, H-01 |
| `DELETE /api/documents/:id` | auth | owner saja | H-01, M-03 |
| `PUT /api/documents/:documentId/versions/:versionId/use` | auth | `verifyAccess` saja | K-01, H-03 |
| `DELETE /api/documents/:documentId/versions/:versionId` | auth | `verifyAccess` saja | K-01, H-03 |
| `GET /api/documents/:documentId/versions/:versionId/file` | auth | `verifyAccess` | M-09, L-05 |

Catatan: seluruh route tulis juga terkena `csrfValidation` global di `app.js:175`, tetapi binding user pada CSRF memiliki masalah urutan middleware yang dibahas di Audit-Authentication M-01.
