# Audit Keamanan Modul Tanda Tangan Paket (Package Signature) - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Tahap | 6 - Tanda Tangan Paket (Package Signature) |
| Tanggal audit | 25 Oktober 2026 |
| Status | Selesai (review statis + unit test terarah + audit dependensi) |
| Metode | Pembacaan kode, penelusuran route -> controller -> use case -> repository -> worker -> storage/PDF -> verifikasi publik, `npm audit --omit=dev`, dan Jest |
| Cakupan | `packageRoutes`, `packageController.signPackage`, `PackageSigningUseCases`, `PackageSigningJobUseCases`, `PrismaPackageRepository` (signature/finalize/status), `PrismaSigningJobRepository`, `signingOutcomeHandlers` (package), `signingJobProcessor`, `PdfService`, `PdfManipulationService`, `VerificationHelper`, `VerificationQueryUseCases`, `VerificationCommandUseCases`, `signatureController` (verifikasi), rate limit, idempotency, schema, dashboard/history paket, dan test paket |
| Di luar cakupan | Audit ulang Authentication, Single Document, Group Document, Package Document, dan Signature; frontend; konfigurasi B2/Redis/PostgreSQL produksi; uji penetrasi dinamis; audit hukum PP 71/2019; dan uji beban |

> Dokumen ini adalah hasil Tahap 6 dari rangkaian audit. Authentication (Tahap 1), Single Document (Tahap 2), Group Document (Tahap 3), Package Document (Tahap 4), dan Signature (Tahap 5) sudah memiliki dokumen terpisah. Modul Package Signature memakai banyak komponen bersama; temuan yang akar masalahnya sudah tercatat di dokumen lain dirujuk, bukan diduplikasi. Fokus dokumen ini adalah eksekusi tanda tangan paket, penyimpanan `PackageSignature`, finalisasi PDF, worker, dan jalur verifikasi.

---

## 1. Ringkasan Eksekutif

Package Signature memiliki beberapa kontrol dasar yang baik: seluruh route paket memakai autentikasi, detail dan daftar paket dibatasi pada pemilik, detail paket tidak mengirim gambar tanda tangan/access code/IP/user agent, jumlah dokumen per paket dibatasi lima, finalisasi item memakai transaksi dan row lock, signature yang dibuat untuk job yang kalah race dibersihkan, worker melewati item yang sudah selesai, dan verifikasi publik memiliki rate limit.

Namun, operasi ini mengubah status dokumen dan membuat bukti hukum, bukan sekadar menempelkan gambar. Dua masalah kritis membuat bukti tersebut tidak dapat dipercaya:

1. **K-01 - Signing paket tidak memeriksa ulang otorisasi per dokumen.** Paket dapat dibuat dari dokumen grup/personal milik pihak lain yang hanya dapat dibaca sebagai signer. Saat paket ditandatangani, pemilik paket menjadi signer seluruh dokumen, lalu finalisasi menandai dokumen `completed` tanpa persetujuan pemilik atau kebijakan grup.
2. **K-02 - Signature DRAFT sudah diterima verifikasi publik.** Jalur job membuat baris `PackageSignature` berstatus `DRAFT` sebelum worker berjalan. Sebelum finalisasi, baris itu merujuk versi sumber, sehingga `/verify-file` menyatakan PDF asli yang belum ditandatangani sebagai `VALID`. Baris DRAFT juga tidak dibersihkan ketika job gagal permanen.
3. **H-01 - Status tanda tangan tidak pernah menjadi `SIGNED`.** `signedAt` tetap null, `signedCount` selalu 0, sedangkan dashboard dan history menampilkan seolah-olah sudah ditandatangani.
4. **H-02 - Finalisasi tidak memeriksa versi aktif dan lifecycle.** Paket lama dapat menimpa revisi yang lebih baru, atau menandatangani dokumen yang sudah dihapus, expired, diarsipkan, atau sedang finalizing.
5. **H-03 dan H-04 - Kontrol konkurensi dan PIN lemah.** Jalur sync mengabaikan idempotency, beberapa job dapat berjalan untuk paket yang sama, status paket dapat mundur dari `completed` ke `partial_failure`, dan PIN hanya melindungi signature pertama serta dapat diverifikasi tanpa lockout melalui `/verify-file`.

### Matriks Severitas

| Severitas | Jumlah | ID |
|---|---:|---|
| Kritis | 2 | K-01, K-02 |
| Tinggi | 4 | H-01 s.d. H-04 |
| Sedang | 8 | M-01 s.d. M-08 |
| Rendah | 5 | L-01 s.d. L-05 |
| **Total temuan** | **19** | |

Catatan: 19 kerentanan dependensi produksi tidak dihitung ulang sebagai temuan baru. Temuan tersebut sudah dicatat sebagai **H-07 pada `Audit-Authentication.md`** dan diringkas pada Bagian 9.

---

## 2. Metodologi dan Cakupan

### 2.1 Pendekatan

- **Static application security testing (manual):** seluruh rantai Package Signature dibaca, termasuk route, controller, facade, sub-use-case, repository, worker outcome, PDF service, verifikasi publik, dashboard/history, idempotency, rate limit, dan schema.
- **Analisis otorisasi per item:** izin membuat paket, izin menandatangani paket, identitas yang dicatat sebagai signer, dan izin menyelesaikan dokumen dibandingkan. Fokus pada perbedaan antara "boleh membaca/menandatangani sebagai partisipan" dan "boleh menyelesaikan dokumen atas nama pemilik".
- **Analisis lifecycle dan TOCTOU:** versi dokumen saat paket dibuat dibandingkan dengan `currentVersionId` saat finalisasi. Status `deletedAt`, `expiresAt`, `archived`, `finalizing`, `groupId`, dan status paket diperiksa terhadap guard yang benar-benar dijalankan.
- **Analisis integritas bukti:** status `PackageSignature`, `signedAt`, `signedCount`, hash yang dipakai verifikasi, metadata yang diekspos, dan hubungan antara baris DRAFT dengan PDF sumber diperiksa.
- **Analisis konkurensi dan idempotency:** dua request sync, dua job dengan key berbeda, retry job, dan transisi status paket ditelusuri terhadap constraint dan operasi update yang tersedia.
- **Analisis worker dan storage:** urutan upload PDF/audit, finalisasi database, rollback, retry, dan pembersihan file diperiksa untuk menemukan orphan dan finalisasi ganda.
- **Analisis validasi input:** kontrak Swagger dibandingkan dengan field yang benar-benar dibaca service; item null, ID tidak dikenal, duplikat, jumlah signature, halaman, dan geometri diuji secara statis.
- **Targeted unit test:** seluruh test paket dijalankan, lalu test yang berhubungan langsung dengan signing dianalisis terpisah.
- **Dependency audit:** `npm audit --omit=dev` untuk dependensi produksi.
- **Verifikasi schema:** enum, default, index, relasi, `onDelete`, dan kolom yang tidak pernah dipakai diperiksa di `prisma/schema.prisma`.

### 2.2 Perintah yang Dijalankan

```powershell
npx jest --coverage=false --no-colors __test__/unit/application/packages
npx jest --coverage=false --no-colors --json __test__/unit/application/packages/PackageSigningUseCases.test.js __test__/unit/application/packages/PackageSigningJobUseCases.test.js __test__/unit/application/packages/controller/packageController.test.js __test__/unit/application/packages/prisma/PrismaPackageRepository.test.js
npm audit --omit=dev
```

### 2.3 Catatan

- Audit ini **bukan penetration test**. Temuan otorisasi, verifikasi DRAFT, race condition, PIN, dan orphan storage perlu direproduksi di staging dengan data nyata.
- Nomor baris mengacu pada working tree saat audit dan dapat bergeser setelah perubahan kode.
- Tidak ada kode sumber yang diubah selama audit ini. Dokumen ini hanya berisi temuan dan rekomendasi.
- Nilai hash, storage key, access code, IP address, email, dan isi file tidak ditampilkan di dokumen ini.
- Unit test yang gagal tidak diperbaiki dalam audit ini; penyebabnya dianalisis sebagai contract drift.
- Istilah "signature" pada dokumen ini berarti baris `PackageSignature` dan/atau tanda tangan yang tertanam di PDF, sesuai konteks.

### 2.4 Risiko Bersama dengan Modul Lain

- **Otorisasi paket:** akar masalah pembuatan paket dari dokumen pihak lain sama dengan **K-01 pada `Audit-PackageDocument.md`**. Pada Package Signature dampaknya adalah eksekusi tanda tangan dan penyelesaian dokumen, bukan penghapusan.
- **Versi aktif:** finalisasi yang tidak memeriksa `currentVersionId` adalah **H-01 pada `Audit-PackageDocument.md`**. Di sini ditambahkan aspek lifecycle, expiry, group, dan finalizing karena operasi signing yang menyentuh dokumen.
- **Status signature:** `PackageSignature` yang selalu DRAFT adalah **H-02 pada `Audit-PackageDocument.md`**. Dokumen ini menganalisis dampaknya terhadap verifikasi dan bukti.
- **Idempotency dan rate limit:** pengabaian idempotency pada sync dan tidak adanya single-flight melengkapi **M-03 dan M-07 pada `Audit-PackageDocument.md`**.
- **PIN dan verifikasi:** PIN hanya pada signature pertama serta kebocoran metadata adalah **H-04 dan M-07 pada `Audit-Signature.md`**; jalur paket menambah masalah karena satu paket berisi beberapa signature dan beberapa dokumen.
- **Audit opsi client:** `auditTrailMode`, `displayQrCode`, dan `category` yang dikendalikan client juga dibahas sebagai **M-02/M-03 pada `Audit-Signature.md`**.
- **Dependensi:** temuan supply chain yang sama dengan **H-07 pada `Audit-Authentication.md`**.
- **Soft delete:** `findUnique` yang tidak difilter adalah **H-01 pada `Audit-Document.md`**. Pada finalisasi paket, dokumen yang sudah dihapus masih dapat dibuatkan versi baru dan ditandai selesai.
- **CSRF:** `csrfValidation` global berjalan sebelum `authMiddleware` (`src/app.js:175`). Ini adalah **M-01 pada `Audit-Authentication.md`**; seluruh endpoint tulis paket tetap membutuhkan `X-CSRF-Token`, tetapi binding user pada token CSRF belum efektif. Tidak dihitung ulang di sini.

---

## 3. Temuan Kritis

### K-01 - Signing paket tidak memeriksa ulang otorisasi per dokumen; pemilik paket dapat menyelesaikan dokumen grup/personal milik pihak lain

**Kategori:** Broken access control / integritas bukti tanda tangan
**Severitas:** Kritis
**Komponen:** `src/application/packages/PackageUseCases.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/domain/DocumentAccessGuard.js`, `src/repository/prisma/PrismaPackageRepository.js`, `src/workers/signingOutcomeHandlers.js`

**Bukti:**

- `createPackage` mengambil dokumen dengan `documentRepository.findById(docId, userId)` lalu hanya memanggil `_verifyAccess` (`PackageUseCases.js:143-150`). `DocumentAccessGuard` mengizinkan owner, signer grup yang tidak REJECTED/CANCELLED, signer personal, signer paket lama, dan admin grup (`DocumentAccessGuard.js:19-60`). Artinya, hak baca/partisipasi diperlakukan sebagai hak membuat amplop.
- `signPackage` hanya memuat paket melalui `_getPackageDetails(packageId, userId)` dan memeriksa `pkg.status === "completed"` (`PackageSigningUseCases.js:66-77`). Tidak ada pemeriksaan ulang `document.userId`, status signer grup, keanggotaan, `groupId`, `deletedAt`, atau versi.
- Semua baris signature memakai `signerId: userId`, yaitu pemilik paket (`PackageSigningUseCases.js:238-250`; `PackageSigningJobUseCases.js:236-251`). Pemilik paket menjadi penandatangan seluruh dokumen, termasuk dokumen milik orang lain.
- `finalizePackageItemDb` hanya mengambil `userId`, `groupId`, dan `type` dokumen, lalu memeriksa keberadaan dokumen (`PrismaPackageRepository.js:96-102`). Setelah membuat versi baru, fungsi ini secara unconditional mengubah `currentVersionId` dan `status` menjadi `COMPLETED` (`:174-182`). Tidak ada pemeriksaan bahwa pemanggil berwenang menyelesaikan dokumen.
- Worker memakai finalisasi yang sama (`signingOutcomeHandlers.js:655-669`), sehingga jalur job memiliki dampak identik.

**Skenario serangan:**

1. User B adalah signer grup pada dokumen milik User A dengan status signer `PENDING`. B belum menyetujui dokumen.
2. B membuat paket yang berisi dokumen A. `createPackage` meloloskan B karena `DocumentAccessGuard` menganggap B signer grup.
3. B memanggil `POST /api/packages/:packageId/sign` dan mengirim konfigurasi tanda tangan. `signPackage` hanya memeriksa bahwa B adalah pemilik paket.
4. PDF ditandatangani dengan identitas B, lalu `finalizePackageItemDb` membuat versi baru, mengubah `currentVersionId`, dan menandai dokumen A `COMPLETED`.
5. Alur persetujuan grup terlewati. Audit package mencatat B sebagai signer, tetapi tidak ada bukti bahwa A atau grup menyetujui penyelesaian tersebut.

Skenario lain: B adalah signer personal pada dokumen A, admin grup, atau mantan anggota yang baris signer-nya belum dibersihkan. Selama `DocumentAccessGuard` masih meloloskan B, B dapat membuat paket dan menyelesaikan dokumen.

**Dampak:**

- Dokumen milik pihak lain dapat diselesaikan secara sepihak tanpa persetujuan pemilik atau grup.
- Tanda tangan B ditempelkan pada dokumen A dan status dokumen berubah menjadi final; ini dapat menjadi bukti palsu bahwa A menyetujui transaksi.
- Kebijakan grup (urutan signer, penolakan, kuorum) dilewati.
- Audit trail tingkat paket tidak cukup untuk membuktikan dasar kewenangan B.
- Risiko hukum dan reputasi tinggi karena sistem menghasilkan dokumen "final" yang tidak sah.

**Perbaikan:**

- Batasi pembuatan paket untuk signing pada dokumen yang benar-benar dimiliki user, atau dokumen dengan mandat/delegasi eksplisit yang tercatat. Hak baca sebagai signer tidak boleh otomatis menjadi hak membuat amplop signing.
- Lakukan pemeriksaan ulang di dalam transaksi signing/finalisasi: identitas pemilik dokumen, status signer yang masih aktif, keanggotaan grup, role, dan kebijakan grup. Tolak dengan 403 jika tidak ada dasar kewenangan.
- Jangan izinkan package signing menyelesaikan dokumen grup kecuali kebijakan grup secara eksplisit mengizinkan penyelesaian lewat paket dan semua syarat grup terpenuhi.
- Catat dasar kewenangan (owner, mandat, kebijakan grup) di audit per item.
- Tambahkan regression test untuk signer grup PENDING, signer personal, admin grup, mantan anggota, dan pemilik dokumen.

**Verifikasi perbaikan:**

- User B tidak dapat membuat paket dari dokumen A, atau paket dapat dibuat tetapi signing ditolak 403.
- Signer grup PENDING tidak dapat menyelesaikan dokumen lewat paket.
- Pemilik dokumen tetap dapat menandatangani paket miliknya.
- Audit per item memuat actor, dokumen, versi, dan dasar kewenangan.

### K-02 - Signature DRAFT dibuat sebelum eksekusi dan diterima verifikasi publik; PDF asli dapat dinyatakan VALID sebelum ditandatangani

**Kategori:** Integritas bukti / false attestation
**Severitas:** Kritis
**Komponen:** `src/application/packages/PackageSigningJobUseCases.js`, `src/repository/prisma/PrismaPackageRepository.js`, `src/application/verification/VerificationHelper.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/workers/signingOutcomeHandlers.js`, `src/workers/signingJobProcessor.js`, `src/infrastructure/pdf/PdfService.js`

**Bukti:**

- Jalur job membuat baris `PackageSignature` sebelum worker berjalan: `buildPackageSigningJobItem` memanggil `createPackageSignaturesOrThrow` (`PackageSigningJobUseCases.js:236-253`), lalu `enqueuePackageSigningJob` mengirim job (`:339-348`). `signedAt` diambil saat enqueue (`:311`), bukan saat PDF benar-benar ditandatangani.
- Baris dibuat tanpa `status` dan tanpa `signedAt` (`PackageSigningUseCases.js:238-250`; `PackageSigningJobUseCases.js:236-251`). Repository memberi default `DRAFT` (`PrismaPackageRepository.js:348`; schema `prisma/schema.prisma:388`).
- `findPackageSignatureById` tidak memfilter status (`PrismaPackageRepository.js:382-406`). Detail paket juga mengembalikan ID seluruh signature, termasuk yang masih DRAFT (`:229-243`).
- `extractStoredHash` memakai `docVersion.signedFileHash || docVersion.hash` (`VerificationHelper.js:31-32`). Sebelum finalisasi, `PackageDocument.docVersion` masih menunjuk versi sumber, sehingga `hash` adalah hash PDF asli.
- `verifyUploadedFile` hanya membandingkan hash upload dengan hash tersebut dan mengembalikan `VALID` bila cocok (`VerificationQueryUseCases.js:51-65`). Tidak ada pemeriksaan `sig.status`, status paket, atau apakah PDF sudah pernah ditandatangani.
- Metadata verifikasi mengembalikan `verificationStatus: "REGISTERED"` dan pesan "Tanda tangan terdaftar dan valid" selama `storedHash` ada (`VerificationHelper.js:75-78`). Ini terjadi bahkan sebelum PDF ditandatangani.
- Access code baru dipasang setelah worker berhasil memfinalisasi item (`signingOutcomeHandlers.js:673-684`). Sebelum itu, signature pertama pun belum terlindungi PIN. Signature kedua dan seterusnya tidak pernah mendapat access code.
- Job yang gagal permanen tidak membersihkan baris DRAFT. `signingJobProcessor` hanya menandai job `failed` (`signingJobProcessor.js:253-267`), dan tidak ada pemanggilan `deleteSignaturesByIds` di `src/workers` untuk kegagalan job.

**Skenario serangan:**

1. Pemilik paket memanggil `POST /api/packages/:packageId/sign` pada mode job. Service membuat baris DRAFT untuk setiap item, lalu mengembalikan HTTP 202 dengan `jobId`.
2. Sebelum worker selesai, pemilik memanggil `GET /api/packages/:packageId` dan membaca ID signature yang baru dibuat.
3. Pemilik mengunggah PDF asli (belum ditandatangani) ke `POST /api/signatures/verify-file` dengan `signatureId` tersebut. `extractStoredHash` memakai `hash` versi sumber, sehingga hash cocok dan respons berisi `verificationStatus: "VALID"`.
4. Pemilik dapat menunjukkan hasil verifikasi itu kepada pihak ketiga sebagai bukti bahwa PDF asli sudah ditandatangani, padahal PDF tersebut masih identik dengan sumber.
5. Jika job kemudian gagal permanen, baris DRAFT tetap ada dan tetap dapat diverifikasi. Jika worker belum berjalan, serangan dapat dilakukan tanpa batas waktu.

**Dampak:**

- PDF yang belum ditandatangani dapat dinyatakan `VALID` oleh endpoint verifikasi publik.
- Bukti tanda tangan dapat dibuat sebelum persetujuan/eksekusi sebenarnya; ini melanggar non-repudiation dan integritas bukti.
- Signature DRAFT dapat muncul di dashboard/history sebagai "SIGNED" (lihat H-01), memperkuat klaim palsu.
- Kegagalan worker meninggalkan bukti hantu yang persisten.
- Kepercayaan pada hasil verifikasi sistem turun drastis.

**Perbaikan:**

- Jangan membuat baris signature yang dapat diverifikasi sebelum eksekusi berhasil. Buat baris di transaksi yang sama dengan finalisasi PDF, atau simpan sebagai `PENDING` yang secara eksplisit tidak dapat diverifikasi dan tidak dikembalikan ke client.
- Filter semua query verifikasi, detail, dashboard, history, dan package detail dengan `status = SIGNED` dan `signedAt IS NOT NULL`.
- Jangan pernah memakai `docVersion.hash` sebagai fallback untuk signature paket. Hanya gunakan `signedFileHash` yang dihasilkan dari PDF final.
- Pindahkan pembuatan access code dan signature row ke setelah PDF sukses, dalam transaksi finalisasi.
- Bersihkan signature DRAFT pada kegagalan job permanen, retry habis, pembatalan, dan TTL; tambahkan cron rekonsiliasi.
- Kembalikan status `NOT_READY`/404 untuk signature yang belum dieksekusi.

**Verifikasi perbaikan:**

- Sebelum worker selesai, `GET /verify/:id` dan `POST /verify-file` tidak menerima signature DRAFT.
- PDF asli yang diunggah sebelum finalisasi menghasilkan `INVALID`, bukan `VALID`.
- Job yang gagal permanen tidak meninggalkan baris yang dapat diverifikasi.
- Hanya PDF final yang hash-nya cocok dengan `signedFileHash` yang menghasilkan `VALID`.

## 4. Temuan Tinggi

### H-01 - Status `PackageSignature` tidak pernah menjadi `SIGNED`; `signedAt` null, `signedCount` 0, dashboard dan history menyesatkan

**Kategori:** Integritas state dan bukti
**Severitas:** Tinggi
**Komponen:** `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/repository/prisma/PrismaPackageRepository.js`, `src/application/dashboard/queries/GetDashboardSummary.js`, `src/repository/prisma/PrismaDashboardRepository.js`, `src/repository/prisma/PrismaHistoryRepository.js`, `src/application/history/queries/GetUserSigningHistory.js`, `src/application/verification/VerificationHelper.js`

**Bukti:**

- Kedua jalur membuat baris signature tanpa `status` dan tanpa `signedAt` (`PackageSigningUseCases.js:238-250`; `PackageSigningJobUseCases.js:236-251`). Repository kemudian memberi default `DRAFT` (`PrismaPackageRepository.js:348`), sesuai default schema (`prisma/schema.prisma:388`).
- Setelah PDF berhasil dibuat dan item difinalisasi, tidak ada kode yang mengubah baris tersebut menjadi `SIGNED` atau mengisi `signedAt`. `updateSignature` sebenarnya mendukung perubahan status dan `signedAt` (`PrismaPackageRepository.js:533-539`), tetapi tidak ada pemanggil yang mengirim `status: "SIGNED"` pada alur package signing. Satu-satunya update massal `PackageSignature` di `src` adalah reset lock oleh cron (`src/cron/cleanupExpiredLocks.js:70`).
- `signedCount` dihitung dari signature berstatus `SIGNED` (`PrismaPackageRepository.js:480-501`). Karena tidak ada baris yang menjadi `SIGNED`, nilai ini selalu 0 untuk paket yang baru ditandatangani.
- Dashboard memaksa status `"SIGNED"` untuk signature paket tanpa melihat kolom status (`GetDashboardSummary.js:164-176`), dan query-nya tidak memfilter status (`PrismaDashboardRepository.js:186-205`). Akibatnya signature DRAFT dari job yang belum selesai dapat tampil sebagai aktivitas "SIGNED".
- History memakai `createdAt` sebagai `signedAt` (`PrismaHistoryRepository.js:61-70`; `GetUserSigningHistory.js:66-70`). Verifikasi publik juga memakai `sig.signedAt || sig.createdAt` (`VerificationHelper.js:75`). Waktu pembuatan baris DRAFT, bukan waktu eksekusi, yang ditampilkan.
- Karena `PackageSignature` menyimpan `status` tetapi status itu tidak pernah dipakai sebagai sumber kebenaran, database, API, dashboard, history, dan verifikasi saling bertentangan.

**Skenario serangan:**

1. Pemilik paket memulai signing mode job. Baris DRAFT dibuat segera.
2. Dashboard/history menampilkan aktivitas bertanda "SIGNED" dengan `updatedAt`/`signedAt` dari `createdAt`, meskipun worker belum berjalan.
3. Pemilik dapat mengklaim dokumen sudah ditandatangani berdasarkan tampilan dashboard, atau sebaliknya auditor melihat baris `DRAFT` di database dan menyimpulkan belum ditandatangani.
4. `signedCount` 0 membuat UI progres paket salah; retry dan laporan otomatis juga salah.

**Dampak:**

- Status bukti tanda tangan tidak dapat dipercaya dan tidak dapat direkonsiliasi.
- Laporan, dashboard, history, dan progres paket menampilkan informasi yang salah.
- Auditor yang membaca database melihat `DRAFT` untuk tanda tangan yang sebenarnya sudah dieksekusi, atau sebaliknya.
- Klaim "sudah ditandatangani" dapat dibuat sebelum eksekusi (berhubungan dengan K-02).
- Query yang mengandalkan `SIGNED` (misalnya `signedCount`) tidak pernah menghitung tanda tangan nyata.

**Perbaikan:**

- Dalam transaksi finalisasi yang sama dengan pembuatan versi baru, ubah semua baris signature item menjadi `SIGNED` dan isi `signedAt` dengan waktu eksekusi sebenarnya.
- Jangan membuat baris DRAFT yang terlihat oleh query publik; gunakan state internal yang eksplisit dan filter semua query dengan `SIGNED`.
- Ubah `signedCount` agar konsisten dengan status final, dan lakukan pengisian ulang data lama secara hati-hati berdasarkan keberadaan versi signed dan `signedFileHash`.
- Dashboard/history harus memakai `signedAt` dan status yang tersimpan, bukan memaksa `"SIGNED"` atau memakai `createdAt`.
- Tambahkan constraint/logic yang memastikan signature hanya `SIGNED` jika `signedAt` terisi dan item sudah difinalisasi.

**Verifikasi perbaikan:**

- Setelah signing sukses, semua baris item berstatus `SIGNED`, `signedAt` terisi, dan `signedCount` sesuai jumlah item.
- Signature yang gagal atau belum dieksekusi tidak muncul sebagai "SIGNED" di dashboard/history.
- Audit database menunjukkan status dan waktu yang sama dengan API.
- Pengisian ulang tidak menandai signature yang tidak pernah dieksekusi sebagai `SIGNED`.

### H-02 - Finalisasi tidak memeriksa versi aktif dan lifecycle; paket lama dapat menimpa revisi baru serta menandatangani dokumen yang dihapus/expired

**Kategori:** Integritas data / TOCTOU (time-of-check to time-of-use)
**Severitas:** Tinggi
**Komponen:** `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/repository/prisma/PrismaPackageRepository.js`, `src/infrastructure/prisma/softDeleteMiddleware.js`, `prisma/schema.prisma`

**Bukti:**

- `signPackage` hanya memeriksa `pkg.status === "completed"` (`PackageSigningUseCases.js:66-77`). Jalur job juga hanya melewati item yang dokumennya sudah `completed` (`PackageSigningJobUseCases.js:217-229`).
- Tidak ada pemeriksaan `currentVersionId`, `deletedAt`, `expiresAt`, `status` selain `completed`, `groupId`, atau status `finalizing`/`archived` di kedua use case. Pencarian kata kunci lifecycle pada `PackageSigningUseCases.js` dan `PackageSigningJobUseCases.js` tidak menemukan referensi tersebut.
- `finalizePackageItemDb` mengambil dokumen hanya untuk `userId`, `groupId`, dan `type` (`PrismaPackageRepository.js:96-102`). Fungsi ini tidak membandingkan `document.currentVersionId` dengan `oldVersionId`, tidak memeriksa `deletedAt`/`expiresAt`, dan tidak memeriksa status grup.
- Fungsi tersebut membuat versi baru dari `oldVersionId`, memindahkan `PackageDocument` secara kondisional berdasarkan `packageId` + `oldVersionId` (`PrismaPackageRepository.js:132-172`), lalu secara unconditional menghubungkan `currentVersion` ke versi baru dan menetapkan `status: COMPLETED` (`:174-182`). Pemeriksaan kondisional hanya melindungi baris `PackageDocument`, bukan versi aktif dokumen.
- Soft delete extension hanya memfilter `findFirst`, `findMany`, dan `count`; `findUnique` tidak difilter (`softDeleteMiddleware.js:11-12`, `:40-60`). Relasi nested pada `findPackageById` juga tidak otomatis difilter. Dokumen yang sudah dihapus dapat tetap berada di paket dan masuk ke finalisasi.
- `Document.expiresAt` dan `SigningPackage.expiresAt` tersedia di schema (`prisma/schema.prisma:178`, `:332`, index `:197`, `:344`), tetapi tidak dipakai oleh alur package signing.
- Untuk dokumen grup, finalisasi tidak memeriksa apakah grup masih aktif, apakah pengguna masih anggota, atau apakah dokumen sedang `finalizing` karena alur grup lain.

**Skenario serangan:**

1. Pemilik membuat paket saat dokumen berada di versi v3.
2. Dokumen diedit atau difinalisasi oleh alur lain menjadi v4. `currentVersionId` sekarang menunjuk v4.
3. Pemilik menandatangani paket lama. Finalisasi membuat v5 dari v3, memindahkan `PackageDocument`, lalu menetapkan v5 sebagai `currentVersionId` dan status `COMPLETED`.
4. Perubahan v4 tidak lagi menjadi versi aktif; dokumen kembali ke konten lama yang ditandatangani, dan revisi baru tampak "hilang" dari current version.
5. Varian lain: dokumen sudah dihapus (soft delete), expired, diarsipkan, atau sedang `finalizing`; paket tetap membuat versi baru dan menandainya selesai tanpa mengubah `deletedAt` atau status lifecycle lainnya.

**Dampak:**

- Revisi terbaru dapat ditimpa secara tidak sengaja; pengguna melihat konten lama sebagai versi aktif.
- Dokumen yang sudah dihapus (soft delete) tetap dapat menerima versi signed baru dan status `completed` sementara `deletedAt` masih terisi; dokumen itu tidak muncul di daftar normal, tetapi versi baru dan bukti tanda tangannya tetap tercipta untuk konten yang seharusnya sudah dihapus. Dokumen expired/archived juga dapat difinalisasi meski status lifecycle-nya tidak mengizinkan.
- Alur grup dan finalizing dapat diselesaikan paksa oleh paket.
- Bukti tanda tangan merujuk versi yang bukan lagi versi yang disetujui.
- Konflik antar-proses tidak terdeteksi; pengguna tidak mendapat 409.

**Perbaikan:**

- Di dalam transaksi finalisasi, lock dokumen lalu periksa: `deletedAt IS NULL`, `currentVersionId = oldVersionId`, status dokumen diizinkan (bukan `completed`, `finalizing`, `archived`, `rejected`, `expired`), `groupId` sesuai konteks, dan `expiresAt` belum lewat. Tolak dengan 409/410 jika gagal.
- Periksa juga `SigningPackage.expiresAt` dan `deletedAt` sebelum enqueue/sign; hentikan job yang sudah tidak valid.
- Gunakan optimistic lock pada `currentVersionId` atau bandingkan versi di `WHERE` saat update; jangan pernah menimpa versi yang lebih baru.
- Untuk dokumen grup, panggil kebijakan grup yang sama dengan finalisasi grup; jangan hanya mengandalkan status `completed`.
- Tambahkan test untuk paket stale, dokumen deleted/expired/archived/finalizing, dan dokumen grup.

**Verifikasi perbaikan:**

- Menandatangani paket setelah dokumen mendapat versi baru menghasilkan 409 dan tidak membuat versi baru.
- Dokumen deleted/expired/archived/finalizing tidak dapat diselesaikan lewat paket.
- `currentVersionId` tidak pernah mundur; versi baru tetap utuh.
- Dua finalisasi paralel hanya menghasilkan satu versi; yang kalah mendapat 409.

### H-03 - Tidak ada single-flight paket; sync mengabaikan idempotency, beberapa job dapat berjalan, dan status paket dapat mundur

**Kategori:** Race condition / idempotency
**Severitas:** Tinggi
**Komponen:** `src/routes/packageRoutes.js`, `src/middleware/requireIdempotencyKey.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/repository/prisma/PrismaPackageRepository.js`, `src/repository/prisma/PrismaSigningJobRepository.js`, `src/workers/signingOutcomeHandlers.js`, `prisma/schema.prisma`

**Bukti:**

- Route signing memakai `requireIdempotencyKey` (`packageRoutes.js:87`), tetapi middleware hanya mewajibkan header ketika `SIGNING_JOB_ENABLED=true` (`requireIdempotencyKey.js:63-86`). Pada mode sync, header opsional dan tidak ditegakkan.
- `signPackage` hanya memakai `idempotencyKey` pada cabang job (`PackageSigningUseCases.js:80-98`, `:105-123`). Cabang sync `_executePackageSigningSync` tidak menerima atau memakai key (`:126-136`).
- Pencarian job existing hanya memeriksa `type` dan `packageId` (`PackageSigningJobUseCases.js:100-119`). Constraint database hanya unik pada `(userId, idempotencyKey)` (`prisma/schema.prisma:567`); tidak ada unique active job per `packageId`, dan tidak ada status `processing` pada paket.
- Enqueue tidak mengubah status paket. Paket tetap `draft` selama job berjalan; dua request dengan key berbeda dapat sama-sama lolos pemeriksaan `pkg.status === "completed"` dan membuat dua job untuk paket yang sama.
- `updatePackageStatus` melakukan update unconditional tanpa guard transisi (`PrismaPackageRepository.js:264-275`). Worker dapat menulis `partial_failure` sebelum throw (`signingOutcomeHandlers.js:724-726`) dan menulis status final di akhir (`:769`). Job yang selesai lebih dulu dapat diubah kembali menjadi `partial_failure` oleh job lain yang lebih lambat.
- Dua request sync paralel dapat memfinalisasi item yang sama. Salah satu akan mendapat konflik dari `PackageDocument` (`PrismaPackageRepository.js:132-145`), lalu request tersebut menghitungnya sebagai gagal dan menulis `partial_failure`, meskipun request lain sudah menyelesaikan paket.

**Skenario serangan:**

1. Pemilik mengirim dua request sign paralel dengan `Idempotency-Key` berbeda. Keduanya melihat paket `draft` dan membuat job.
2. Kedua worker memproses dokumen yang sama. Satu menyelesaikan item, yang lain mendapat konflik atau memproses ulang; status paket dan versi dapat berubah-ubah.
3. Setelah job pertama menulis `completed`, job kedua yang mengalami transient failure menulis `partial_failure`. UI kembali menampilkan paket gagal.
4. Pada mode sync, header idempotency diabaikan sepenuhnya. Retry jaringan dapat menandatangani ulang dan membuat versi baru.

**Dampak:**

- Double signing, duplikasi versi, dan pemborosan storage/CPU.
- Status paket tidak stabil dan dapat mundur; klien melakukan retry yang memperburuk keadaan.
- Audit dan laporan akhir tidak konsisten.
- Beban PDF global (concurrency 1) dapat dipenuhi request duplikat.
- Risiko biaya dan kebingungan operasional.

**Perbaikan:**

- Wajibkan `Idempotency-Key` untuk semua mode signing dan terapkan pada jalur sync; simpan hasil request sehingga retry mengembalikan hasil yang sama.
- Tambahkan state machine paket: `draft -> processing -> completed|partial_failure`, dengan transisi atomik dan guard `WHERE status = ...`.
- Terapkan single-flight per paket: partial unique index pada `SigningJob(packageId)` untuk status `queued|processing`, advisory lock, atau row lock paket saat enqueue.
- Tolak request konkuren dengan 409/423 atau kembalikan job yang sama.
- Jangan pernah menulis `completed -> partial_failure`; gunakan prioritas status dan transisi eksplisit.
- Tambahkan test konkurensi dua request/dengan key berbeda dan retry setelah completed.

**Verifikasi perbaikan:**

- Dua request paralel hanya menghasilkan satu job/versi; yang lain mendapat 409 atau reuse.
- Status paket tidak pernah mundur dari `completed`.
- Sync menolak/mengembalikan hasil yang sama untuk key yang sama.
- Tidak ada versi ganda atau item yang ditandatangani dua kali.

### H-04 - Kontrol PIN paket lemah dan fail-open; hanya signature pertama, `verify-file` tanpa lockout, kode 24-bit

**Kategori:** Autentikasi verifikasi / perlindungan bukti
**Severitas:** Tinggi
**Komponen:** `src/infrastructure/pdf/PdfService.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/workers/signingOutcomeHandlers.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/application/verification/VerificationCommandUseCases.js`, `src/controllers/signatureController.js`, `src/middleware/rateLimitMiddleware.js`, `prisma/schema.prisma`

**Bukti:**

- Access code hanya dibuat jika `options.displayQrCode && options.verificationUrl && auditMode !== "none"` (`PdfService.js:206-207`). Jika client memilih `displayQrCode=false` atau `auditTrailMode="none"`, tidak ada PIN sama sekali.
- Hanya signature pertama per item yang menerima access code: `firstSignatureId` dipilih di sync (`PackageSigningUseCases.js:253`) dan job (`PackageSigningJobUseCases.js:257`), lalu `updateSignature(firstSignatureId, { accessCode })` dipanggil (`PackageSigningUseCases.js:292-294`; `signingOutcomeHandlers.js:673-684`). Signature kedua dan seterusnya tidak pernah mendapat PIN.
- Update access code di worker bersifat best-effort dan error ditelan (`signingOutcomeHandlers.js:675-683`). Jika update gagal setelah finalisasi, bahkan signature pertama tidak terlindungi.
- `/verify-file` membandingkan `sig.accessCode` secara inline tanpa counter/lockout (`VerificationQueryUseCases.js:43-49`). Lockout hanya ada pada endpoint unlock (`VerificationCommandUseCases.js:18-43`; `signatureController.js:139-160`). Penyerang dapat memakai `/verify-file` untuk menebak PIN tanpa terkunci.
- Kode dibuat dari `crypto.randomBytes(3)` atau 24 bit (`PdfService.js:207`), disimpan plaintext di kolom `accessCode` (`prisma/schema.prisma:389`), dan dibandingkan dengan operator `!==` yang tidak constant-time (`VerificationQueryUseCases.js:47`; `VerificationCommandUseCases.js:27`).
- Rate limit verifikasi 30 request/menit per IP (`rateLimitMiddleware.js:163-171`) membatasi satu IP, tetapi tidak membatasi serangan terdistribusi dan tidak mengunci signature.

**Skenario serangan:**

1. Penyerang memperoleh `signatureId` pertama dari QR/link atau dari kebocoran ID.
2. Penyerang memanggil `/verify-file` berulang kali dengan PDF asli dan PIN tebakan. Tidak ada lockout pada endpoint ini.
3. Dengan ruang kode 24 bit dan rate limit per IP, penyerang terdistribusi dapat menebak PIN dalam waktu yang jauh lebih singkat daripada lockout 3 percobaan.
4. Untuk signature kedua dan seterusnya, tidak ada PIN sama sekali; siapa pun yang memiliki ID dapat memverifikasi dan melihat metadata.
5. Jika update access code worker gagal, signature pertama juga dapat diverifikasi tanpa PIN.

**Dampak:**

- PIN tidak memberikan perlindungan yang konsisten; sebagian signature dapat diakses tanpa PIN.
- Brute force PIN lebih mudah karena `verify-file` tidak berbagi lockout.
- Kode 24 bit dan plaintext meningkatkan dampak kebocoran database.
- Verifikasi publik dapat digunakan untuk mengonfirmasi dokumen dan metadata tanpa otorisasi.
- Rasa aman yang palsu: UI menampilkan "dilindungi PIN" padahal hanya satu signature yang dilindungi.

**Perbaikan:**

- Terapkan PIN di level item paket, bukan per signature pertama; semua signature item harus mewarisi proteksi yang sama, atau gunakan token item.
- Wajibkan PIN untuk semua endpoint verifikasi, termasuk `/verify-file`, dan gunakan lockout bersama (Redis + fallback database) yang fail-closed.
- Generate kode minimal 6-8 karakter alfanumerik acak (atau token 128-bit); simpan HMAC/hash dengan salt, bukan plaintext; bandingkan constant-time.
- Update access code dalam transaksi finalisasi; jika gagal, gagalkan item, jangan best-effort.
- Jangan mengembalikan signature ID yang belum final atau non-pertama tanpa PIN.
- Tambahkan rate limit per signature, bukan hanya per IP, dan alarm untuk pola tebakan.

**Verifikasi perbaikan:**

- Semua signature dalam satu item memerlukan PIN yang sama.
- Salah PIN di `/verify-file` dan `/unlock` berbagi counter dan lockout.
- Database tidak menyimpan access code plaintext.
- Finalisasi gagal jika access code tidak berhasil dipasang.
- Signature non-pertama tidak dapat diverifikasi tanpa PIN.

---

## 5. Temuan Sedang

### M-01 - Kontrak payload dan validasi tidak konsisten; item null menjadi 500, ID tak dikenal diabaikan, geometri tidak divalidasi

**Kategori:** Validasi input / kontrak API
**Severitas:** Sedang
**Komponen:** `src/docs/swagger/package.swagger.js`, `src/controllers/packageController.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/infrastructure/pdf/PdfManipulationService.js`

**Bukti:**

- Swagger mewajibkan `documentId` untuk setiap item (`package.swagger.js:162-171`), tetapi service memfilter berdasarkan `packageDocId` (`PackageSigningUseCases.js:177`; `PackageSigningJobUseCases.js:231`). Client yang mengikuti dokumentasi tidak akan pernah mencocokkan item.
- Controller hanya memeriksa bahwa `signatures` adalah array tidak kosong (`packageController.js:244-248`). Tidak ada schema per item, pemeriksaan tipe, UUID, jumlah maksimum, atau field yang tidak dikenal.
- Item `null` menyebabkan akses `sig.packageDocId` di dalam `signaturesPayload.filter(...)` melempar TypeError dan menghasilkan 500. ID `packageDocId` yang tidak dikenal diabaikan tanpa error; jika semua item tidak cocok, setiap dokumen gagal dengan pesan "Konfigurasi tanda tangan tidak ditemukan" tetapi respons tetap 200 (lihat M-05). Duplikat `packageDocId` diterima dan dapat membuat beberapa signature pada posisi yang sama.
- `pageNumber`, `positionX`, `positionY`, `width`, dan `height` tidak divalidasi. PDF melewati signature tanpa gambar/width/height (`PdfManipulationService.js:113-127`) dan melewati halaman di luar rentang (`:167-172`), tetapi baris database tetap dibuat dan dokumen tetap ditandai selesai.
- Tidak ada batas jumlah signature per dokumen atau per paket; hanya jumlah dokumen yang dibatasi (`src/config/constants.js:30`).

**Skenario serangan:**

1. Client mengirim payload sesuai Swagger (`documentId`) dan menerima 200 dengan status `partial_failure` karena tidak ada item yang cocok.
2. Penyerang mengirim `signatures: [null]` dan memicu 500; log error dan stack trace dapat membocorkan detail internal.
3. Penyerang mengirim `pageNumber: 9999` atau `width: 0`; PDF tidak menampilkan tanda tangan, tetapi dokumen tetap `completed` dan signature row tetap ada.
4. Payload besar dengan ribuan signature memperlambat PDF engine dan database.

**Dampak:**

- Kontrak API tidak dapat dipakai; client dan server tidak sinkron.
- Input invalid menghasilkan 500, bukan 400 yang dapat ditindaklanjuti.
- Tanda tangan dapat "hilang" dari PDF tanpa error, menciptakan bukti yang tidak sesuai.
- Permukaan DoS dan data sampah meningkat.

**Perbaikan:**

- Gunakan schema validation (misalnya Zod/Joi) untuk setiap item: `packageDocId` UUID yang termasuk paket, `signatureImageUrl` valid, `pageNumber` >= 1 dan <= jumlah halaman, koordinat 0..1, width/height > 0, method/category allowlist, dan batas jumlah.
- Samakan Swagger dengan implementasi (`packageDocId`), atau dukung `documentId` sebagai alias yang dipetakan dengan jelas.
- Tolak item null, ID tidak dikenal, dan duplikat dengan 400 beserta detail item.
- Gagalkan item jika PDF tidak menggambar semua signature yang diminta; jangan menandai completed jika ada signature yang dilewati.
- Batasi ukuran payload dan jumlah signature.

**Verifikasi perbaikan:**

- Payload sesuai dokumentasi berhasil.
- Null, ID asing, duplikat, halaman di luar rentang, dan geometri invalid menghasilkan 400.
- Tidak ada dokumen completed dengan signature yang tidak terlihat di PDF.
- Batas jumlah signature ditegakkan sebelum PDF engine.

### M-02 - Client mengontrol `auditTrailMode`, `displayQrCode`, dan `category`; audit trail/QR dapat dimatikan atau signer disembunyikan

**Kategori:** Integritas audit
**Severitas:** Sedang
**Komponen:** `src/controllers/packageController.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/infrastructure/pdf/PdfService.js`

**Bukti:**

- Controller membaca `auditTrailMode` langsung dari body dan meneruskannya (`packageController.js:244`, `:257`). Nilai default hanya `"embedded"`; tidak ada allowlist atau kebijakan server.
- `displayQrCode` diambil dari signature pertama yang dikirim client (`PackageSigningUseCases.js:258`; `PackageSigningJobUseCases.js:259`), lalu diteruskan ke PDF service (`PackageSigningUseCases.js:278`).
- `PdfService._prepareAuditTrailBeforeSigning` hanya membuat audit trail dan access code jika `displayQrCode && verificationUrl && auditMode !== "none"` (`PdfService.js:202-216`). `auditTrailMode="none"` mematikan audit trail dan PIN sekaligus.
- `category` diambil dari payload (`PackageSigningUseCases.js:245`; `PackageSigningJobUseCases.js:246`). Audit trail hanya memasukkan signer dengan `category === "signing"` (`PdfService.js:191-193`). Signer dapat mengirim `category: "annotation"` agar tanda tangannya tetap digambar di PDF tetapi tidak tercantum di daftar signer audit.

**Skenario serangan:**

1. Pemilik paket mengirim `auditTrailMode: "none"`; PDF tetap ditandatangani secara kriptografis, tetapi tidak memiliki audit trail dan tidak memiliki PIN.
2. Pemilik mengirim `displayQrCode: false`; tidak ada QR/verification URL dan tidak ada access code.
3. Pemilik mengirim `category: "annotation"`; tanda tangan terlihat di PDF, tetapi namanya hilang dari daftar signer pada audit trail.
4. Pemilik mengklaim dokumen ditandatangani tanpa jejak audit yang memadai, atau menyembunyikan keterlibatannya.

**Dampak:**

- Audit trail dan QR dapat dimatikan oleh pihak yang berkepentingan, melemahkan bukti.
- Signer dapat menyembunyikan identitasnya dari audit meskipun tanda tangannya ada di PDF.
- PIN dapat dihilangkan secara tidak langsung.
- Kepatuhan PP 71/2019 dan kebijakan internal tidak dapat dijamin.

**Perbaikan:**

- Jadikan audit trail dan QR wajib untuk package signing; abaikan atau tolak `"none"` dan `displayQrCode=false` untuk alur ini.
- Tetapkan `category` di server berdasarkan jenis aksi (signing), bukan dari client. Jika annotation memang didukung, buat endpoint/role terpisah dan tetap audit.
- Catat opsi yang diminta client dan opsi yang benar-benar diterapkan di audit.
- Validasi `auditTrailMode` terhadap allowlist (`embedded`, `separate`) dan tolak nilai lain.

**Verifikasi perbaikan:**

- Client tidak dapat mematikan audit/QR/PIN.
- `category` tidak dapat dipakai untuk menghilangkan signer dari audit.
- Audit mencatat semua signature yang tertanam.
- Nilai opsi invalid menghasilkan 400.

### M-03 - Tidak ada rate limit pada `/sign`, jumlah signature tidak dibatasi, antrean PDF global tidak terbatas

**Kategori:** Denial of service / resource exhaustion
**Severitas:** Sedang
**Komponen:** `src/routes/packageRoutes.js`, `src/controllers/packageController.js`, `src/app.js`, `src/infrastructure/pdf/PdfService.js`, `src/utils/asyncLimiter.js`, `src/config/constants.js`

**Bukti:**

- Endpoint upload memakai `packageUploadRateLimiter` (`packageRoutes.js:28`, `:35`, `:41`), tetapi endpoint `POST /:packageId/sign` tidak memakai limiter apa pun (`:87`).
- Controller hanya memeriksa array tidak kosong (`packageController.js:246-248`); tidak ada batas jumlah signature per request/dokumen.
- Body JSON dibatasi 10 MB secara global (`src/app.js:160`), tetapi 10 MB cukup untuk puluhan ribu objek signature kecil atau beberapa gambar base64.
- `PdfService` memakai `PDF_SIGNING_CONCURRENCY` default 1 (`PdfService.js:15-16`), dan `createAsyncLimiter` menyimpan queue tanpa batas (`asyncLimiter.js:1-25`). Satu request dengan banyak signature dapat memonopoli antrean global.
- Jumlah dokumen dibatasi 5 (`constants.js:30`), tetapi jumlah signature per dokumen tidak dibatasi. Setiap signature menjadi satu insert dan satu operasi gambar.

**Skenario serangan:**

1. Penyerang mengirim ribuan signature untuk satu dokumen (gambar data URI kecil) dalam beberapa request.
2. Setiap request masuk ke queue PDF global dengan concurrency 1; request lain menunggu tanpa batas.
3. Database menerima ribuan insert; worker dan API kehabisan memori/CPU.
4. Tidak ada 429 atau backpressure; penyerang dapat mengulang.

**Dampak:**

- Seluruh pengguna terkena antrean PDF; signing orang lain tertunda.
- Memory/CPU spike dan potensi crash.
- Biaya storage dan database meningkat.
- Worker starvation dan timeout.

**Perbaikan:**

- Tambahkan rate limit khusus sign per user/IP (misalnya 5-10 request/jam) dan kuota signature harian.
- Batasi jumlah signature per dokumen (misalnya 3-5) dan per request; validasi sebelum enqueue.
- Gunakan queue dengan batas panjang dan tolak dengan 429/503 saat penuh.
- Batasi ukuran payload dan total byte gambar per request.
- Pisahkan pool PDF untuk package dan personal, atau gunakan worker terisolasi dengan timeout.
- Tambahkan monitoring queue depth dan latency.

**Verifikasi perbaikan:**

- Request melebihi batas mendapat 429 tanpa memasuki PDF engine.
- Queue memiliki batas dan metrik.
- Satu request besar tidak menunda semua pengguna.
- Jumlah signature maksimum ditegakkan di API dan worker.

### M-04 - Idempotency job tidak terikat payload; key sama dengan konfigurasi berbeda diam-diam memakai job lama

**Kategori:** Idempotency correctness
**Severitas:** Sedang
**Komponen:** `src/application/packages/PackageSigningJobUseCases.js`, `src/repository/prisma/PrismaSigningJobRepository.js`, `src/application/documents/DocumentSignatureJobUseCases.js`

**Bukti:**

- `enqueuePackageSigningJob` memanggil `signingJobService.enqueueJob` tanpa `payloadFingerprint` (`PackageSigningJobUseCases.js:339-348`), padahal repository menerima parameter tersebut (`PrismaSigningJobRepository.js:40-41`).
- `_assertSameFingerprint` langsung return jika fingerprint lama atau baru null (`PrismaSigningJobRepository.js:272-283`). Untuk job paket, fingerprint selalu null, sehingga pengecekan tidak pernah berjalan.
- `resolveExistingPackageSigningJob` hanya membandingkan `type` dan `packageId` (`PackageSigningJobUseCases.js:100-119`). Signature image, posisi, halaman, opsi QR/audit, dan item tidak dibandingkan.
- Sebagai pembanding, jalur personal menghitung fingerprint payload (`DocumentSignatureJobUseCases.js:24-31`), sehingga package tertinggal dari kontrol yang sudah ada.

**Skenario serangan:**

1. Pengguna mengirim sign dengan `Idempotency-Key: X` dan konfigurasi tanda tangan A. Job dibuat.
2. Pengguna menyadari posisi/gambar salah, mengubah payload menjadi B, dan mengirim ulang dengan key X (misalnya karena retry client).
3. Service menemukan job lama dengan tipe dan packageId sama, lalu mengembalikan `reused: true` tanpa membandingkan payload. Konfigurasi B diabaikan; PDF memakai A.
4. Pengguna mengira B yang ditandatangani; bukti yang dihasilkan tidak sesuai kehendak.

**Dampak:**

- Perubahan konfigurasi tanda tangan hilang secara diam-diam.
- Client menerima 202 dan mengira request baru diproses.
- Perbedaan antara yang disetujui pengguna dan yang tertanam di PDF.
- Audit dan persetujuan tidak dapat dipertanggungjawabkan.

**Perbaikan:**

- Hitung fingerprint kanonis dari payload package (ID paket, versi item, packageDocId, hash gambar, halaman, geometri, method/category, opsi audit/QR) dan kirim ke `enqueueJob`.
- Tolak dengan 409 jika key sama tetapi fingerprint berbeda.
- Simpan fingerprint di job dan audit; gunakan juga pada jalur sync.
- Tambahkan test same key/same payload, same key/different payload, dan retry.

**Verifikasi perbaikan:**

- Key sama + payload sama mengembalikan job yang sama.
- Key sama + payload berbeda menghasilkan 409.
- Fingerprint stabil untuk payload yang setara.
- Tidak ada job lama yang dipakai untuk konfigurasi baru.

### M-05 - Sync selalu mengembalikan 200 "berhasil" meski semua item gagal; item yang sudah completed dihitung sukses

**Kategori:** Error handling / semantik API
**Severitas:** Sedang
**Komponen:** `src/application/packages/PackageSigningUseCases.js`, `src/controllers/packageController.js`, `src/workers/signingOutcomeHandlers.js`

**Bukti:**

- `_executePackageSigningSync` mengumpulkan `results.success` dan `results.failed`; status menjadi `partial_failure` jika ada yang gagal (`PackageSigningUseCases.js:191-198`). Fungsi tetap mengembalikan objek normal (`:209-218`).
- Controller selalu memanggil `sendSuccess(res, "Paket berhasil ditandatangani.", result)` (`packageController.js:275`) tanpa melihat `result.status`. Semua item gagal tetap menghasilkan HTTP 200 dan pesan berhasil.
- Dokumen yang sudah `completed` langsung dimasukkan ke `results.success` (`PackageSigningUseCases.js:162-169`). Ini membuat jumlah "sukses" lebih besar dari jumlah dokumen yang benar-benar ditandatangani pada request tersebut.
- Jalur job melempar error jika semua item gagal (`signingOutcomeHandlers.js:578-579`, `:798-807`), sehingga perilaku sync dan job tidak konsisten.
- Swagger hanya mendokumentasikan respons 200 "Semua dokumen paket berhasil ditandatangani" (`package.swagger.js:186-205`), tanpa skema partial/gagal.

**Skenario serangan:**

1. Semua item gagal karena gambar rusak atau versi tidak valid.
2. API mengembalikan 200 dengan `message: "Paket berhasil ditandatangani."` dan `status: "partial_failure"`.
3. Client yang hanya memeriksa HTTP status menganggap semuanya berhasil, tidak melakukan retry, dan menutup transaksi.
4. Pengguna lain melihat dokumen belum ditandatangani, tetapi UI sudah menampilkan sukses.

**Dampak:**

- Klien salah memahami hasil; retry tidak dilakukan.
- Bukti parsial dianggap final.
- Dukungan pelanggan dan rekonsiliasi manual meningkat.
- Kontrak API menyesatkan.

**Perbaikan:**

- Gunakan 207 Multi-Status untuk partial success, 422/500 jika semua item gagal, dan 200 hanya jika semua item yang diminta benar-benar ditandatangani.
- Bedakan `signed`, `skipped_already_completed`, dan `failed` dalam response.
- Perbarui Swagger dan client; sertakan `errorCode` per item.
- Audit kegagalan dan sediakan endpoint status/retry.

**Verifikasi perbaikan:**

- Semua gagal menghasilkan non-2xx.
- Partial menghasilkan 207 dengan daftar gagal.
- Item yang sudah completed tidak dihitung sebagai signed baru.
- Client tidak menampilkan sukses jika ada item gagal.

### M-06 - Audit signing tidak lengkap dan best-effort; tidak ada audit per item, user agent tidak disimpan, waktu bukan waktu eksekusi

**Kategori:** Audit dan logging
**Severitas:** Sedang
**Komponen:** `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`, `src/workers/signingOutcomeHandlers.js`, `prisma/schema.prisma`

**Bukti:**

- Jalur sync hanya menulis satu audit `SIGN_PACKAGE` setelah loop (`PackageSigningUseCases.js:200-202`). Tidak ada audit per dokumen, per signature, atau untuk item yang gagal.
- Audit sync berada di luar `try` item; jika `auditService.log` gagal, request mengembalikan 500 setelah dokumen sudah difinalisasi. Tidak ada kompensasi.
- Jalur worker juga hanya menulis satu audit tingkat paket dan menelan error (`signingOutcomeHandlers.js:774-786`). Tidak ada audit untuk enqueue, item gagal, retry, atau job failed.
- `userAgent` tidak dimasukkan ke data signature pada kedua jalur (`PackageSigningUseCases.js:238-250`; `PackageSigningJobUseCases.js:236-251`), meskipun kolom tersedia di schema (`prisma/schema.prisma:386`).
- `signedAt` diambil sebelum loop/enqueue (`PackageSigningUseCases.js:155`; `PackageSigningJobUseCases.js:311`), dan `consentTimestamp` diambil saat baris DRAFT dibuat (`:248`/`:249`). Ini bukan waktu eksekusi PDF.
- Audit trail PDF memakai `signaturesToEmbed` dan `signedAt` yang sama; tidak ada bukti hash sebelum/sesudah per item di audit log aplikasi.

**Skenario serangan:**

1. Sebagian item gagal, tetapi audit hanya mencatat "bulk signing" tanpa detail item yang gagal.
2. Auditor tidak dapat menentukan kapan tepatnya PDF ditandatangani, dari IP/UA mana, dan versi dokumen mana yang ditandatangani.
3. Audit log gagal ditulis setelah finalisasi; API 500, tetapi dokumen sudah final dan tidak ada jejak audit.
4. Retry menulis audit ganda atau tidak menulis audit sama sekali.

**Dampak:**

- Forensik dan kepatuhan tidak memadai.
- Tidak dapat membedakan sukses, gagal, dan skip.
- Waktu tanda tangan tidak akurat; consent timestamp mendahului eksekusi.
- Kegagalan audit dapat membuat API tampak gagal padahal dokumen sudah final.

**Perbaikan:**

- Tulis audit per item dalam transaksi/outbox yang sama dengan finalisasi: actor, documentId, versi sebelum/sesudah, hash, IP, user agent, waktu eksekusi, hasil, dan error.
- Simpan `userAgent` di `PackageSignature` dan audit.
- Gunakan waktu aktual saat PDF berhasil ditandatangani, bukan waktu request/enqueue.
- Jangan menelan kegagalan audit untuk operasi final; gunakan outbox/retry agar tidak memblokir response.
- Audit enqueue, retry, cancel, dan permanent failure.

**Verifikasi perbaikan:**

- Setiap item memiliki audit sukses/gagal.
- `userAgent` dan IP tercatat.
- Timestamp audit sesuai eksekusi.
- Kegagalan audit tidak membuat state dokumen dan audit berbeda.
- Retry tidak menduplikasi audit.

### M-07 - Metadata verifikasi mengekspos email/IP/storage key; signature non-pertama tidak dilindungi PIN

**Kategori:** Privasi / information disclosure
**Severitas:** Sedang
**Komponen:** `src/application/verification/VerificationHelper.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/application/packages/PackageSigningUseCases.js`, `src/application/packages/PackageSigningJobUseCases.js`

**Bukti:**

- `formatVerificationMetadata` mengembalikan `signerEmail`, `signerIpAddress`, `originalDocumentUrl`, dan `storedFileHash` (`VerificationHelper.js:70-82`).
- `verifyUploadedFile` menyebarkan seluruh metadata tersebut ke response setelah PIN (jika ada) tanpa memandang apakah hash cocok (`VerificationQueryUseCases.js:57-65`). File yang salah pun tetap membocorkan metadata. Tidak ada pemfilteran berdasarkan sensitivitas.
- `originalDocumentUrl` berasal dari `docVersion.url` (`VerificationHelper.js:79`), yang merupakan URL/key objek storage asli, bukan URL publik yang ditandatangani.
- Hanya signature pertama yang memiliki `accessCode` (H-04). Signature kedua dan seterusnya dapat diverifikasi tanpa PIN jika ID-nya diketahui.
- Detail paket mengembalikan ID seluruh signature (`PrismaPackageRepository.js:229-243`), sehingga pemilik dapat memperoleh ID non-pertama dan membagikannya.
- Respons terkunci sebelum PIN hanya menyembunyikan metadata, bukan menghapusnya; setelah unlock, semua field di atas dikembalikan.

**Skenario serangan:**

1. Penyerang memperoleh ID signature non-pertama (misalnya dari log, API, atau tautan yang dibagikan).
2. Karena tidak ada access code, `/verify-file` atau `/verify/:id` mengembalikan email, IP, judul, dan path storage.
3. Penyerang menggunakannya untuk phishing, enumerasi, atau mengakses objek storage jika bucket salah konfigurasi.
4. Bahkan untuk signature pertama, PIN hanya melindungi satu dari beberapa tanda tangan dalam item.

**Dampak:**

- Kebocoran PII (email, IP) dan informasi internal storage.
- Enumerasi dokumen dan pengguna.
- Perlindungan PIN tidak konsisten.
- Risiko akses tidak sah ke objek B2 jika URL/key dapat ditebak atau bucket terbuka.

**Perbaikan:**

- Kembalikan DTO verifikasi minimum: nama tampilan signer (opsional), judul dokumen, waktu tanda tangan, dan status valid/invalid. Jangan kembalikan email, IP, path storage, atau hash mentah.
- Terapkan PIN/token di level item untuk semua signature.
- Gunakan signed URL berumur pendek jika file asli perlu ditampilkan; jangan pernah mengembalikan object key.
- Tambahkan test snapshot untuk response publik.

**Verifikasi perbaikan:**

- Response publik tidak memuat email, IP, object key, atau hash.
- Semua signature item memerlukan PIN/token.
- Object storage tidak dapat diakses tanpa URL bertanda tangan.
- Test privasi gagal jika field sensitif muncul.

### M-08 - Kegagalan sync setelah upload meninggalkan PDF/audit orphan; rollback hanya menghapus baris database

**Kategori:** Integritas storage / cleanup
**Severitas:** Sedang
**Komponen:** `src/application/packages/PackageSigningUseCases.js`, `src/infrastructure/pdf/PdfService.js`, `src/infrastructure/pdf/AuditTrailUploader.js`, `src/repository/backblaze/BackblazeFileStorage.js`

**Bukti:**

- `PdfService._uploadSignedPdf` mengunggah PDF ke storage sebelum database finalisasi (`PdfService.js:273-281`). Nama file memakai `randomBytes(16)` sehingga setiap percobaan membuat objek baru (`:279`).
- Audit trail juga diunggah sebelum finalisasi (`PackageSigningUseCases.js:298-299`).
- Finalisasi database baru dilakukan setelah kedua upload (`:301-313`).
- Jika finalisasi gagal, `catch` hanya menghapus signature (`:329-337`). Tidak ada pemanggilan `fileStorage.deleteFile` atau pembersihan objek PDF/audit.
- `fileStorage` tersedia di dependency use case, tetapi tidak dipakai untuk rollback storage.
- Jalur job memakai storage key deterministik per job/item (`signingOutcomeHandlers.js:619-624`) sehingga retry menimpa objek yang sama, tetapi jalur sync memakai nama acak dan dapat menumpuk orphan setiap retry.

**Skenario serangan:**

1. Penyerang memicu kegagalan finalisasi (misalnya dengan membuat konflik versi atau mematikan database sementara) setelah PDF berhasil diunggah.
2. API mengembalikan error, signature dihapus, tetapi PDF signed dan audit trail tetap tersimpan di B2.
3. Penyerang mengulang berkali-kali; storage terisi file sensitif yang tidak memiliki referensi database.
4. Jika path dapat dienumerasi atau bocor, file yatim dapat diakses.

**Dampak:**

- Biaya storage meningkat dan file sensitif tertinggal.
- Data yatim menyulitkan penghapusan/retensi dan audit.
- Potensi kebocoran dokumen yang seharusnya gagal.
- Rekonsiliasi manual diperlukan.

**Perbaikan:**

- Gunakan storage key deterministik per paket/item/versi; retry menimpa objek yang sama.
- Simpan status upload dan lakukan finalisasi database sebelum commit, atau gunakan pola dua fase: upload ke staging, finalisasi, lalu promote.
- Pada rollback, hapus PDF dan audit yang sudah diunggah; jika gagal, masukkan ke queue pembersihan.
- Tambahkan cron rekonsiliasi antara storage dan tabel `DocumentVersion`/audit.
- Terapkan kebijakan lifecycle pada prefix sementara.

**Verifikasi perbaikan:**

- Kegagalan finalisasi yang disengaja tidak meninggalkan objek baru.
- Retry memakai key yang sama.
- Cron menemukan nol orphan setelah skenario gagal.
- File sensitif tidak dapat diakses tanpa referensi database.

---

## 6. Temuan Rendah

| ID | Temuan | Bukti | Dampak | Perbaikan |
|---|---|---|---|---|
| L-01 | Response verifikasi dan detail paket tidak menetapkan `Cache-Control: no-store` | `securityMiddleware.js:26-49` hanya menetapkan CSP, nosniff, X-Frame-Options, dan Referrer-Policy; `responseHelper.js:17-24` tidak menambahkan cache header; `signatureController.js:113-126`, `:194-220`; `packageController.js:224-234` | Metadata signature, judul, dan hasil verifikasi dapat tersimpan di cache browser/proxy, terutama di perangkat bersama | Set `Cache-Control: no-store`, `Pragma: no-cache`, dan `Expires: 0` untuk semua response verifikasi dan detail paket; terapkan middleware khusus |
| L-02 | Judul dokumen dibocorkan sebelum PIN diverifikasi | `VerificationQueryUseCases.js:26-37` mengembalikan `documentTitle` dan `type` saat `isLocked`; `signatureController.js:113-124` meneruskannya | Penyerang tanpa PIN dapat mengetahui judul dokumen sensitif dan melakukan enumerasi | Respons terkunci hanya boleh memuat status terkunci dan `signatureId`; kirim judul setelah PIN benar |
| L-03 | Access code 24-bit, disimpan plaintext, dan dibandingkan non-constant-time | `PdfService.js:207` memakai `randomBytes(3)`; `schema.prisma:389` menyimpan `accessCode` sebagai string; `VerificationQueryUseCases.js:47` dan `VerificationCommandUseCases.js:27` memakai `!==` | Ruang kode hanya 16.777.216; kebocoran database langsung membocorkan PIN; timing attack teoretis | Gunakan kode minimal 6-8 karakter alfanumerik atau token 128-bit; simpan HMAC/hash dengan salt; bandingkan constant-time; rotasi dan audit |
| L-04 | URL gambar tanda tangan tidak diikat ke konten immutable/hash | `schema.prisma:371-372` menyimpan `signatureImageUrl` dan `storageKey` opsional; `PackageSigningUseCases.js:241` dan `PackageSigningJobUseCases.js:239` menerima URL dari client; `PdfManipulationService.js:50-62` mengambil gambar saat signing; tidak ada hash gambar di schema | Gambar yang ditampilkan/diambil ulang dapat berubah setelah consent, sementara PDF final memakai gambar lama; bukti visual dan database dapat berbeda | Simpan gambar sebagai asset immutable dengan SHA-256; tolak URL eksternal yang mutable; verifikasi hash saat finalisasi; simpan `storageKey` wajib dan signed URL berumur pendek |
| L-05 | Tidak ada test verifikasi/worker paket; test stale membuat CI merah; coverage mengecualikan repository/worker/infrastructure/routes | Hasil Jest: 4 gagal dari 116; `PrismaPackageRepository.test.js:242-247` masih mengharapkan `createManyAndReturn`; 3 kegagalan `PackageTrashUseCases.test.js` karena mock owner-check; `__test__/workers/signingOutcomeHandlers.test.js` tidak memiliki test package; `package.json:88-93` hanya mengukur `src/application`, `src/domain`, dan `src/controllers` | Regresi keamanan tidak terdeteksi; CI tidak dapat menjadi gate; jalur verifikasi dan finalisasi worker tidak terlindungi test | Perbaiki 4 test stale; tambahkan test DRAFT vs SIGNED, PIN, versi stale, job failure cleanup, konkurensi, dan worker package; perluas coverage ke repository/worker/infrastructure/routes |

---

## 7. Kontrol Keamanan yang Sudah Baik

- **Autentikasi seluruh route paket:** setiap endpoint memakai `authMiddleware` (`packageRoutes.js:21-101`). Verifikasi publik memakai `verificationRateLimiter` (`signatureRoutes.js:41-67`).
- **Otorisasi baca berbasis pemilik:** `findPackageById` memeriksa `signingPackage.userId` sebelum mengambil detail (`PrismaPackageRepository.js:201-214`); `findAllPackages` memfilter `userId` (`:449-457`).
- **Detail paket tidak mengirim PII signature:** query hanya memilih `id`, `signerId`, posisi, method, category, dan `createdAt`; tidak mengirim `signatureImageUrl`, `accessCode`, `ipAddress`, atau `userAgent` (`PrismaPackageRepository.js:223-253`).
- **Batas dasar:** maksimal 5 dokumen per paket (`constants.js:30`), maksimal 20 versi (`:32`), dan body JSON 10 MB (`app.js:160`). Ini bukan kontrol yang memadai untuk jumlah signature (M-03), tetapi membatasi ukuran dasar.
- **Finalisasi item atomik:** `finalizePackageItemDb` memakai transaksi dan `SELECT ... FOR UPDATE` (`PrismaPackageRepository.js:82-93`), serta memindahkan `PackageDocument` secara kondisional berdasarkan `packageId` + `oldVersionId` (`:132-172`). Ini mencegah double finalize pada baris paket yang sama.
- **Rollback signature:** kegagalan PDF/finalisasi sync menghapus signature yang dibuat (`PackageSigningUseCases.js:329-337`); signature yang dibuat untuk job yang kalah race dibersihkan (`PackageSigningJobUseCases.js:189-199`, `:350-367`).
- **Idempotency job dasar:** route mewajibkan key saat job mode (`requireIdempotencyKey.js:84-86`), dan job existing dengan key sama dikembalikan (`PackageSigningJobUseCases.js:100-119`). Namun binding payload belum ada (M-04).
- **Worker idempotent:** worker melewati dokumen yang sudah `completed` (`signingOutcomeHandlers.js:631-639`) dan memakai storage key deterministik per job/item (`:619-624`), sehingga retry tidak membuat versi baru untuk item yang sudah selesai.
- **Rate limit verifikasi dan lockout unlock:** verifikasi publik dibatasi 30 request/menit per IP (`rateLimitMiddleware.js:163-171`); unlock memiliki lockout 3 percobaan/30 menit (`VerificationCommandUseCases.js:18-43`) dan 5 percobaan/15 menit di controller (`signatureController.js:139-160`). Gap ada pada `/verify-file` (H-04).
- **Audit tingkat paket tersedia:** sync menulis `SIGN_PACKAGE` (`PackageSigningUseCases.js:200-202`); worker menulis audit best-effort (`signingOutcomeHandlers.js:774-786`). Ini belum memadai untuk per item (M-06).
- **Cache invalidation:** setelah signing, cache daftar paket dan cache dokumen user diinvalidasi (`PackageSigningUseCases.js:204-207`; `signingOutcomeHandlers.js:788-789`).
- **PDF ditandatangani secara kriptografis dan di-hash:** `PdfService` memakai `PdfCryptographicSigner` dan menyimpan `signedFileHash` (`PdfService.js:226-266`; `PackageSigningUseCases.js:296-313`). Integritas file final lebih baik daripada sekadar gambar visual, meskipun status/verifikasinya bermasalah (K-02/H-01).
- **Shortcut paket completed:** `signPackage` mengembalikan respons already-completed sebelum membuat signature baru (`PackageSigningUseCases.js:74-77`). Ini mengurangi re-signing pada kasus normal, tetapi tidak menutup race (H-03).

---

## 8. Hasil Pengujian

### 8.1 Unit Test Terarah

Perintah:

```powershell
npx jest --coverage=false --no-colors __test__/unit/application/packages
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
| `prisma/PrismaPackageRepository.test.js` | 24 | 23 | 1 | Test masih mengharapkan `createManyAndReturn`; repository sekarang memakai `$transaction` dengan `packageSignature.create` per baris (`__test__/unit/application/packages/prisma/PrismaPackageRepository.test.js:242-247`) |
| `PackageUploadUseCases.test.js` | 16 | 16 | 0 | - |
| `controller/packageController.test.js` | 21 | 21 | 0 | - |
| `PackageSigningJobUseCases.test.js` | 18 | 18 | 0 | - |
| `PackageSigningUseCases.test.js` | 10 | 10 | 0 | - |
| `PackageTrashUseCases.test.js` | 12 | 9 | 3 | Mock mengharapkan `findDeletedPackageById(packageId)` dan pemeriksaan owner eksplisit; kode sekarang mengirim `userId` dan mengandalkan filter repository |
| `PackageUseCases.test.js` | 9 | 9 | 0 | - |
| `PackageQueryUseCases.test.js` | 6 | 6 | 0 | - |

Test yang berhubungan langsung dengan signing dan controller dijalankan terpisah:

```text
Tests: 73 total, 72 passed, 1 failed
Suites: 4 total, 3 passed, 1 failed
```

Empat suite tersebut adalah `PackageSigningUseCases.test.js` (10/10), `PackageSigningJobUseCases.test.js` (18/18), `packageController.test.js` (21/21), dan `PrismaPackageRepository.test.js` (23/24).

### 8.2 Interpretasi

- Kegagalan terutama berasal dari **stale mock/contract drift**, bukan bukti langsung regresi runtime:
  - repository signature berubah dari `createManyAndReturn` ke transaksi `create`;
  - `restoreMyPackage`/`hardDeletePackage` sekarang memanggil `findDeletedPackageById(packageId, userId)`, dan keamanan BOLA bergantung pada filter `userId` di repository;
  - security test lama mengharapkan pemeriksaan owner eksplisit di service, sedangkan implementasi sekarang mengandalkan query owner-scoped.
- Meskipun demikian, suite yang merah adalah risiko rilis: CI tidak dapat dijadikan gate, dan regresi keamanan baru dapat lolos tanpa terdeteksi.
- Test signing yang lulus hanya membuktikan happy path: pembuatan signature, pemanggilan PDF, dan rollback dasar. Test tersebut tidak membuktikan tidak adanya K-01, K-02, H-01, H-02, H-03, atau H-04.
- Tidak ada test yang memverifikasi bahwa signature DRAFT ditolak oleh endpoint verifikasi, bahwa PDF asli tidak menghasilkan `VALID`, atau bahwa signature non-pertama memerlukan PIN.

### 8.3 Celah Test

- `PackageSigningUseCases.test.js` menguji sign sebagai pemilik paket, tetapi tidak menguji dokumen milik pihak lain, signer grup PENDING, atau dokumen yang dihapus/expired.
- `PackageSigningJobUseCases.test.js` menguji pembuatan job dan idempotency dasar, tetapi tidak menguji fingerprint payload, dua job dengan key berbeda, atau kegagalan job yang meninggalkan DRAFT.
- `PrismaPackageRepository.test.js` menguji finalize, tetapi tidak menguji `currentVersionId` yang sudah berubah, `deletedAt`, `expiresAt`, atau status `finalizing`.
- Tidak ada test untuk `VerificationQueryUseCases`/`VerificationCommandUseCases`; jalur `/verify-file` dan PIN tidak tercakup.
- `__test__/workers/signingOutcomeHandlers.test.js` tidak memiliki test untuk handler package, finalisasi per item, access code, atau status package.
- Tidak ada test konkurensi dua request sync, dua job, atau retry setelah completed.
- Tidak ada test audit per item, `userAgent`, atau waktu eksekusi.
- Tidak ada test orphan storage setelah kegagalan finalisasi.
- `collectCoverageFrom` di `package.json:88-93` hanya mencakup `src/application/**`, `src/domain/**`, dan `src/controllers/**`; `src/repository/**`, `src/workers/**`, `src/infrastructure/**`, dan `src/routes/**` tidak diukur, padahal banyak logika kunci ada di sana.

---

## 9. Audit Dependensi

Perintah:

```bash
npm audit --omit=dev
```

Ringkasan snapshot:

```text
vulnerabilities: critical 6, high 12, moderate 1, low 0, info 0, total 19
production dependencies: 487
```

Temuan ini **sama dengan H-07 pada `Audit-Authentication.md`** dan tidak diberi ID baru di dokumen ini. Tabel berikut memetakan seluruh paket pada snapshot agar relevansi dengan Package Signature terlihat.

| Severity | Paket | Jalur | Relevansi untuk Package Signature |
|---|---|---|---|
| Kritis | `@signpdf/placeholder-pdfkit010` | transitive | Placeholder tanda tangan PDF |
| Kritis | `@signpdf/placeholder-plain` | direct | Placeholder tanda tangan PDF |
| Kritis | `crypto-js` | transitive | Kriptografi/sertifikat |
| Kritis | `pdfkit` | transitive | Pembuatan/embed PDF |
| Kritis | `proxy-addr` | transitive | IP spoofing pada rate limit/audit |
| Kritis | `tar` | transitive | Dependensi build/arsip |
| Tinggi | `@mapbox/node-pre-gyp` | transitive | Build native module |
| Tinggi | `@prisma/config` | transitive | Konfigurasi database/migrasi |
| Tinggi | `@signpdf/signer-p12` | direct | Signing PKCS#12 |
| Tinggi | `body-parser` | transitive | Parsing body request |
| Tinggi | `canvas` | transitive | Render/konversi gambar |
| Tinggi | `deepmerge-ts` | transitive | Konfigurasi |
| Tinggi | `follow-redirects` | transitive | HTTP client/redirect |
| Tinggi | `multer` | direct | Upload verifikasi/package |
| Tinggi | `node-forge` | direct | Kriptografi/sertifikat |
| Tinggi | `pdfjs-dist` | direct | Parsing/validasi PDF |
| Tinggi | `prisma` | direct | Database client |
| Tinggi | `sharp` | direct | Pemrosesan gambar |
| Sedang | `ip-address` | transitive | Parsing IP/rate limit |

Dampak untuk Package Signature:

- `@signpdf/*`, `pdfkit`, `pdfjs-dist`, `canvas`, dan `sharp` berada di jalur pembuatan, embedding, dan validasi PDF. Kerentanan di sini dapat memengaruhi finalisasi, kualitas PDF, atau memori worker.
- `multer` dan `body-parser` berada di jalur request/verifikasi; DoS pada parser dapat memblokir signing.
- `node-forge` dan `crypto-js` terkait kriptografi/sertifikat; kelemahan di sini dapat melemahkan tanda tangan kriptografis.
- `prisma`/`@prisma/config` memengaruhi layer database dan migrasi.
- `proxy-addr` dan `ip-address` memengaruhi key rate limit dan IP yang dicatat di audit.

Rekomendasi:

- Upgrade paket yang memiliki fix, terutama `multer`, `pdfjs-dist`, `proxy-addr`, `tar`, dan `body-parser`.
- Isolasi `@signpdf`, `pdfkit`, `pdfjs-dist`, `canvas`, dan `sharp` di worker dengan resource limit, sandbox, dan timeout.
- Jalankan `npm audit` di CI dan review manual untuk paket tanpa fix.
- Jangan mengekspos error parser PDF ke client.

---

## 10. Rencana Remediasi

### P0 - Hari Ini

1. **K-01:** Batasi pembuatan paket pada dokumen milik user atau mandat eksplisit. Lakukan recheck otorisasi per dokumen di dalam transaksi signing/finalisasi, termasuk status signer grup, keanggotaan, role, dan kebijakan grup. Larang package signing menyelesaikan dokumen grup tanpa kebijakan yang sah.
2. **K-02:** Hentikan verifikasi terhadap signature DRAFT. Hanya izinkan verifikasi jika `status = SIGNED`, `signedAt` terisi, dan `signedFileHash` berasal dari PDF final. Buat signature row setelah eksekusi sukses, dan bersihkan DRAFT pada kegagalan permanen.

### P1 - 1-3 Hari

3. **H-01:** Set `status = SIGNED` dan `signedAt` dalam transaksi finalisasi; perbaiki `signedCount`, dashboard, dan history agar memakai state tersimpan.
4. **H-02:** Tambahkan guard `currentVersionId`, `deletedAt`, `expiresAt`, status lifecycle, dan `groupId` di finalisasi; kembalikan 409/410 dan jangan membuat versi baru jika guard gagal.
5. **H-03:** Wajibkan idempotency di semua mode; tambahkan state machine paket dan single-flight per paket; guard transisi status agar `completed` tidak dapat mundur.
6. **H-04:** Terapkan PIN di level item untuk semua signature; hash access code; gunakan constant-time comparison; lockout bersama untuk unlock dan verify-file; gagalkan finalisasi jika access code tidak terpasang.
7. **M-01:** Validasi payload per item dan samakan kontrak Swagger (`packageDocId`); tolak null, ID asing, duplikat, halaman/geometri invalid, dan jumlah berlebih.
8. **M-05:** Gunakan 207/422/500 yang sesuai; bedakan signed, skipped, dan failed; perbarui kontrak client.
9. **M-08:** Gunakan storage key deterministik dan bersihkan PDF/audit pada rollback; tambahkan rekonsiliasi storage.

### P2 - 1-2 Minggu

10. **M-02:** Jadikan audit trail dan QR wajib untuk package signing; tetapkan category di server; tolak opsi yang melemahkan bukti.
11. **M-03:** Rate limit endpoint sign, batasi jumlah signature, gunakan queue bounded, dan tambahkan timeout/resource limit PDF.
12. **M-04:** Hitung dan simpan fingerprint payload package; tolak key sama dengan payload berbeda.
13. **M-06:** Audit per item dengan actor, versi, hash, IP, user agent, waktu eksekusi, dan hasil; gunakan outbox/retry.
14. **M-07:** Kembalikan DTO verifikasi minimum; hapus email/IP/object key/hash mentah; terapkan PIN/token di level item.
15. **L-01 s.d. L-05:** Tambahkan `Cache-Control: no-store`, sembunyikan judul sebelum PIN, perkuat access code, buat gambar immutable, dan perbaiki test/coverage.
16. **Dependensi:** Upgrade paket yang dapat di-fix; isolasi PDF/image parser di worker dengan resource limit.
17. **Test/CI:** Perbaiki 4 test stale; tambahkan regression test untuk K-01, K-02, H-01 s.d. H-04, M-01, M-03, M-04, M-05, dan M-08; jadikan CI gate.

---

## 11. Checklist Verifikasi Perbaikan

| ID | Item verifikasi | Status |
|---|---|---|
| K-01 | User tidak dapat membuat/menyelesaikan paket dari dokumen milik pihak lain; signer grup PENDING, mantan anggota, dan admin grup tanpa mandat ditolak; audit mencatat dasar kewenangan | [ ] |
| K-02 | Verifikasi menolak signature DRAFT; PDF asli tidak pernah `VALID` sebelum finalisasi; job gagal tidak meninggalkan signature yang dapat diverifikasi | [ ] |
| H-01 | Semua signature final berstatus `SIGNED`, `signedAt` terisi, `signedCount` benar, dashboard/history memakai state tersimpan | [ ] |
| H-02 | Paket stale menghasilkan 409; `currentVersionId` tidak mundur; dokumen deleted/expired/archived/finalizing dan dokumen grup tidak dapat diselesaikan lewat paket | [ ] |
| H-03 | Hanya satu job/request aktif per paket; sync memakai idempotency; status tidak pernah mundur dari `completed`; tidak ada versi ganda | [ ] |
| H-04 | Semua signature item memerlukan PIN; lockout berlaku di `/verify-file` dan `/unlock`; access code tidak plaintext; finalisasi gagal jika PIN gagal dipasang | [ ] |
| M-01 | Payload sesuai dokumentasi berhasil; null/ID asing/duplikat/halaman invalid menghasilkan 400; tidak ada completed dengan signature yang dilewati | [ ] |
| M-02 | Client tidak dapat mematikan audit/QR/PIN atau menyembunyikan signer dari audit | [ ] |
| M-03 | Rate limit dan kuota signature berlaku; queue bounded; request berlebih mendapat 429 | [ ] |
| M-04 | Key sama + payload berbeda menghasilkan 409; payload sama mengembalikan job yang sama | [ ] |
| M-05 | Semua gagal menghasilkan non-2xx; partial menghasilkan 207; item skipped tidak dihitung signed | [ ] |
| M-06 | Setiap item memiliki audit sukses/gagal dengan IP, user agent, versi, hash, dan waktu eksekusi; audit tidak hilang saat retry | [ ] |
| M-07 | Response publik tidak memuat email/IP/object key/hash mentah; semua signature item memerlukan PIN/token | [ ] |
| M-08 | Kegagalan finalisasi tidak meninggalkan objek PDF/audit; retry memakai key sama; rekonsiliasi menemukan nol orphan | [ ] |
| L-01 | Response verifikasi/detail memakai `Cache-Control: no-store` | [ ] |
| L-02 | Judul dokumen tidak dikirim sebelum PIN benar | [ ] |
| L-03 | Access code kuat, disimpan hashed, dan dibandingkan constant-time | [ ] |
| L-04 | Gambar tanda tangan immutable, ter-hash, dan terikat pada signature | [ ] |
| L-05 | 4 test stale diperbaiki; test verifikasi/worker/konkurensi ditambahkan; coverage repository/worker/infrastructure/routes diukur | [ ] |

---

## 12. Batasan Audit

- Ini **bukan penetration test**. Temuan berbasis review statis, unit test yang ada, dan `npm audit`; race condition, verifikasi DRAFT, PIN brute force, dan orphan storage perlu direproduksi di staging.
- Tidak memeriksa data database nyata, konfigurasi bucket B2/lifecycle, Redis, Cloudflare, pipeline CI/CD, atau frontend.
- Authentication, Single Document, Group Document, Package Document, dan Signature tidak diaudit ulang; temuan yang menyentuhnya di sini hanya yang memakai endpoint/guard/repository/worker/verifikasi bersama.
- Signing worker, PDF generation, verifikasi sertifikat, dan sandbox parser tidak dianalisis mendalam; fokus pada alur package dan dampak keamanannya.
- Unit test yang gagal tidak diperbaiki dalam audit ini; kegagalan dianalisis sebagai contract drift.
- Nomor baris dapat bergeser setelah perubahan kode.
- Prioritas dapat berubah setelah mempertimbangkan konteks bisnis, retensi legal, dan paparan deployment sebenarnya.
- Tidak ada uji beban atau uji konkurensi nyata terhadap PostgreSQL/B2/Redis/worker.
- Kesimpulan hukum mengenai kekuatan tanda tangan elektronik dan kepatuhan PP 71/2019 memerlukan kajian hukum terpisah; dokumen ini hanya menilai kontrol teknis.

---

## Lampiran A - Peta File yang Diaudit

| File | Peran |
|---|---|
| `src/routes/packageRoutes.js` | Definisi endpoint paket, middleware auth, rate limit, dan urutan route |
| `src/controllers/packageController.js` | Validasi request, pemanggilan sign, dan response |
| `src/application/packages/PackageUseCases.js` | Facade, createPackage, dan wiring sub-use-case |
| `src/application/packages/PackageSigningUseCases.js` | Signing sync, pembuatan signature, PDF, finalisasi, rollback, audit |
| `src/application/packages/PackageSigningJobUseCases.js` | Enqueue job, idempotency, pre-create signature, payload |
| `src/application/packages/PackageQueryUseCases.js` | Daftar dan detail paket dengan cache |
| `src/repository/prisma/PrismaPackageRepository.js` | Query paket, signature, finalisasi item, status, access code |
| `src/repository/prisma/PrismaSigningJobRepository.js` | Enqueue/reuse job, fingerprint, status job |
| `src/workers/signingOutcomeHandlers.js` | Outcome package, finalisasi per item, access code, audit, status |
| `src/workers/signingJobProcessor.js` | Claim/run/finalize job, retry transient, mark failed |
| `src/infrastructure/pdf/PdfService.js` | Generate PDF, audit trail, access code, upload signed PDF |
| `src/infrastructure/pdf/PdfManipulationService.js` | Fetch/embed gambar, gambar visual, skip halaman invalid |
| `src/infrastructure/pdf/AuditTrailUploader.js` | Upload audit trail terpisah |
| `src/repository/backblaze/BackblazeFileStorage.js` | Upload/hapus objek PDF dan audit di storage |
| `src/application/verification/VerificationHelper.js` | Hash fallback, metadata verifikasi, tipe repository |
| `src/application/verification/VerificationQueryUseCases.js` | Detail verifikasi, verifikasi file, pencarian lintas tipe |
| `src/application/verification/VerificationCommandUseCases.js` | Unlock PIN, retry count, lockout |
| `src/controllers/signatureController.js` | Response verifikasi, unlock, verify-file |
| `src/routes/signatureRoutes.js` | Endpoint verifikasi publik dan rate limit |
| `src/middleware/rateLimitMiddleware.js` | Rate limit verifikasi dan upload paket |
| `src/middleware/requireIdempotencyKey.js` | Kewajiban dan validasi header idempotency |
| `src/infrastructure/prisma/softDeleteMiddleware.js` | Perilaku soft delete dan batas `findUnique` |
| `src/application/dashboard/queries/GetDashboardSummary.js` | Normalisasi aktivitas paket |
| `src/repository/prisma/PrismaDashboardRepository.js` | Query signature paket terbaru |
| `src/application/history/queries/GetUserSigningHistory.js` | Normalisasi history paket |
| `src/repository/prisma/PrismaHistoryRepository.js` | Query history signature paket |
| `prisma/schema.prisma` | Model, enum, default, index, relasi, onDelete |
| `__test__/unit/application/packages/*` | Unit test paket, signing, controller, repository |
| `__test__/workers/signingOutcomeHandlers.test.js` | Test outcome handler (belum mencakup package) |
| `package.json` | Konfigurasi Jest, coverage, dan dependensi |

---

## Lampiran B - Peta Endpoint dan Otorisasi

| Method dan path | Middleware | Guard/otorisasi aktual | Risiko terkait |
|---|---|---|---|
| `POST /api/packages` | auth | user; `DocumentAccessGuard` (owner/signer/admin grup) | K-01 |
| `GET /api/packages` | auth | pemilik paket | L-01, M-03 |
| `GET /api/packages/:packageId` | auth | pemilik paket; mengembalikan ID signature termasuk DRAFT | K-02, H-01, M-07 |
| `POST /api/packages/:packageId/sign` | auth, idempotency kondisional | pemilik paket; tidak recheck akses/versi/lifecycle per dokumen | K-01, K-02, H-01 s.d. H-04, M-01 s.d. M-08 |
| `GET /api/signatures/verify/:signatureId` | verification rate limit | publik; PIN hanya jika `accessCode` ada; DRAFT diterima | K-02, H-04, M-07, L-02 |
| `POST /api/signatures/verify/:signatureId/unlock` | verification rate limit | publik + PIN; lockout 3/30 menit dan 5/15 menit | H-04, L-03 |
| `POST /api/signatures/verify-file` | verification rate limit, multer | publik; PIN jika `accessCode` ada; tanpa lockout; DRAFT diterima | K-02, H-04, M-07 |
| `GET /api/dashboard` | auth | user; signature paket dipaksa `"SIGNED"` | H-01, L-01 |
| `GET /api/history` | auth | user; memakai `createdAt` sebagai `signedAt` | H-01, L-01 |

Catatan: seluruh route tulis juga terkena `csrfValidation` global di `app.js:175`, tetapi binding user pada CSRF memiliki masalah urutan middleware yang dibahas di `Audit-Authentication.md` M-01. Hanya endpoint upload/presigned/confirm paket yang memakai rate limiter; endpoint sign tidak.


