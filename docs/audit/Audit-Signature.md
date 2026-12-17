# Audit Keamanan Modul Tanda Tangan Personal (Single Signature) - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Tahap | 5 - Tanda Tangan Personal (Single Signature) |
| Tanggal audit | 25 Oktober 2026 |
| Status | Selesai (review statis + unit test terarah + audit dependensi) |
| Metode | Pembacaan kode, penelusuran route -> controller -> use case -> repository -> Prisma extension/storage, `npm audit --omit=dev`, dan Jest |
| Cakupan | `signatureRoutes`, `signatureController`, `DocumentSignatureUseCases`, `DocumentSignatureJobUseCases`, `PrismaSignatureRepository`, pipeline PDF (`PdfService`, `PdfSigningCore`, `PdfManipulationService`, `AuditTrailGenerator`, `AuditTrailUploader`), verification use case/helper, finalisasi personal di `signingOutcomeHandlers`, `softDeleteMiddleware`, idempotency, rate limit, upload verifikasi, schema, container, swagger, dan test yang tersedia |
| Di luar cakupan | Audit ulang Authentication, Single Document, Group Management, Group Document, dan Package Document; signing worker/PDF engine secara mendalam; verifikasi rantai sertifikat; frontend; konfigurasi cloud/B2; uji penetrasi dinamis; dan audit konfigurasi deployment |

> Dokumen ini adalah hasil Tahap 5 untuk modul tanda tangan personal yang dipakai Single Document. Group Signature dan Package Signature tidak diaudit ulang; temuan pada komponen bersama hanya dibahas sebatas dampaknya pada alur personal dan dirujuk ke dokumen audit masing-masing. Tidak ada kode sumber yang diubah selama audit ini.

---

## 1. Ringkasan Eksekutif

Modul tanda tangan personal memiliki beberapa kontrol dasar yang baik: endpoint signing memakai autentikasi, kepemilikan dokumen diperiksa sebelum signing, teks consent diisi server-side, IP address dan user agent dicatat, gambar tanda tangan dibatasi ukurannya, PDF ditandatangani secara kriptografis dengan sertifikat P12, versi final dan status dokumen diperbarui dalam satu transaksi pada jalur sync, verifikasi publik dibatasi 30 request/menit per IP, dan unlock PIN memiliki lockout di database serta Redis. Idempotency job juga memakai unique constraint `(userId, idempotencyKey)` dan fingerprint payload.

Namun, modul ini memiliki dua kegagalan kritis yang saling memperkuat. Pertama, endpoint personal hanya memeriksa kepemilikan dokumen, sehingga dokumen grup dan item paket dapat ditandatangani di luar workflow-nya lalu ditandai `completed`. Kedua, baris signature tetap menempel pada versi sumber yang belum ditandatangani, sedangkan hash PDF bertanda tangan disimpan pada versi baru. Akibatnya verifikasi membandingkan file dengan hash dokumen asli: PDF bertanda tangan dinyatakan `INVALID`, sedangkan PDF asli tanpa tanda tangan dinyatakan `VALID`. Lima prioritas utama:

1. **K-01 - Endpoint personal menjadi bypass workflow grup dan paket.** `_loadPersonalSigningContext` hanya memeriksa `document.userId`, lalu `_persistSignedVersionAtomically` menetapkan `status: completed` dan `currentVersionId` tanpa memeriksa `groupId`, `type`, status workflow, atau signer yang masih pending. Uploader dokumen grup dapat menyelesaikan dokumennya sendiri tanpa persetujuan signer lain dan tanpa finalisasi grup. Pemilik item paket juga dapat menandai item selesai lebih dulu; `signPackage` kemudian menganggap item itu sukses dan menandai paket `completed`.
2. **K-02 - Verifikasi terbalik: file asli dinyatakan valid, file bertanda tangan dinyatakan tidak valid.** Signature dibuat pada `documentVersionId` sumber, lalu versi baru dibuat dengan `signedFileHash`. Tidak ada kode yang memindahkan signature ke versi baru. `findByIdForVerification` membaca versi sumber, dan `extractStoredHash` memakai `signedFileHash || hash`; karena versi sumber tidak memiliki `signedFileHash`, yang dipakai adalah hash PDF asli.
3. **H-01 - Signing tidak memeriksa versi aktif.** Client dapat mengirim `documentVersionId` lama; signing lalu membuat versi baru dari versi lama dan menimpa `currentVersionId` yang lebih baru. Dua request paralel juga dapat saling menimpa.
4. **H-02 dan H-03 - Bukti dari percobaan gagal tetap dapat diverifikasi.** Verifikasi tidak memeriksa `status`, `deletedAt`, atau finalisasi dokumen. Rollback memakai `deleteMany`, yang diubah menjadi soft delete; `findUnique` pada verifikasi tetap menemukan baris `SIGNED` yang sudah "dibatalkan".
5. **H-04 - Lockout PIN dapat dilewati lewat `/verify-file`.** Endpoint ini hanya memakai rate limit 30/menit per IP, tidak menaikkan `retryCount` dan tidak memeriksa `lockedUntil`. Access code hanya 6 karakter hex (24 bit) dan disimpan plaintext, sehingga brute force menjadi realistis bila dilakukan terdistribusi.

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

- **Static application security testing (manual):** seluruh rantai tanda tangan personal dibaca, termasuk route, controller, use case, job use case, repository, Prisma soft-delete extension, pipeline PDF, uploader audit trail, verification helper/use case, worker outcome, middleware idempotency/rate limit, schema, dan wiring container.
- **Analisis otorisasi per-operasi:** setiap endpoint dipetakan ke guard yang dipakai, lalu dibandingkan dengan objek yang benar-benar diubah. Fokus pada perbedaan hak pemilik dokumen, anggota grup, signer grup, pemilik paket, dan publik.
- **Analisis lifecycle dan versi:** status dokumen (`draft`, `pending`, `finalizing`, `completed`, `archived`, `expired`) dan `currentVersionId` diperiksa terhadap seluruh operasi signing, termasuk jalur sync dan job.
- **Analisis integritas bukti:** relasi `SignaturePersonal.documentVersionId`, `DocumentVersion.signedFileHash`, `Document.currentVersionId`, status signature, access code, audit trail, dan hash yang dipakai verifikasi dibandingkan dengan state akhir.
- **Analisis soft delete:** perilaku `findUnique`, `findFirst`, `findMany`, `delete`, dan `deleteMany` diperiksa terhadap `softDeleteMiddleware`, terutama karena verifikasi memakai `findUnique` dan rollback memakai `deleteMany`.
- **Analisis verifikasi publik:** endpoint QR, unlock PIN, dan verifikasi file diperiksa untuk status signature, finalisasi, PII, entropy access code, lockout, dan perbandingan hash.
- **Targeted unit test:** test personal signing, job use case, dan worker outcome dijalankan untuk melihat kondisi awal dan kesesuaian kontrak.
- **Dependency audit:** `npm audit --omit=dev` untuk dependensi produksi.
- **Verifikasi schema:** constraint, index, default, foreign key, dan `onDelete` diperiksa di `prisma/schema.prisma` karena beberapa asumsi keamanan bergantung pada constraint yang tidak ada.

### 2.2 Perintah yang Dijalankan

```powershell
npx jest --coverage=false __test__/unit/application/documents/DocumentSignatureUseCases.test.js __test__/unit/application/documents/DocumentSignatureJobUseCases.test.js __test__/workers/signingOutcomeHandlers.test.js
npm audit --omit=dev --json
```

### 2.3 Catatan

- Audit ini **bukan penetration test**. Temuan otorisasi, versi, soft delete, verifikasi, dan brute force PIN perlu direproduksi di staging dengan data nyata.
- Nomor baris mengacu pada working tree saat audit dan dapat bergeser setelah perubahan kode.
- Tidak ada kode sumber yang diubah selama audit ini. Dokumen ini hanya berisi temuan dan rekomendasi.
- Nilai hash, storage key, access code, IP address, dan isi file tidak ditampilkan di dokumen ini.
- Unit test yang gagal tidak diperbaiki dalam audit ini; penyebabnya dianalisis sebagai contract drift.

### 2.4 Risiko Bersama dengan Modul Lain

- **Soft delete dan `findUnique`:** akar masalah yang sama dengan **H-01 pada `Audit-Document.md`** dan **H-02 pada `Audit-GroupDocument.md`**. Pada modul personal dampaknya adalah signature yang sudah di-rollback tetap dapat diverifikasi.
- **Versi aktif dan signing versi lama:** pola yang sama dengan **H-01 pada `Audit-PackageDocument.md`**. Pada modul personal dampaknya adalah revisi dokumen dapat mundur dan signature set lama menimpa yang baru.
- **Idempotency:** inkonsistensi jalur sync/job juga dibahas sebagai **M-07 pada `Audit-PackageDocument.md`**.
- **Rate limit signing:** **M-03 pada `Audit-PackageDocument.md`**, **M-06 pada `Audit-GroupDocument.md`**, dan **M-08 pada `Audit-Document.md`**.
- **PII verifikasi publik:** **M-09 pada `Audit-PackageDocument.md`**. Pada modul personal, PII dapat terbuka langsung pada signature yang tidak memiliki access code, atau setelah unlock/verify-file; access code hanya melindungi signature pertama.
- **URL gambar tanda tangan yang mutable:** **M-09 pada `Audit-GroupDocument.md`** dan **M-06 pada `Audit-PackageDocument.md`**.
- **Signing grup tanpa pemeriksaan ulang:** **M-07 pada `Audit-GroupDocument.md`**; hak upload yang terlalu luas adalah **H-01 pada `Audit-GroupDocument.md`**.
- **CSRF:** `csrfValidation` global berjalan sebelum `authMiddleware` (`app.js:175`). Ini adalah **M-01 pada `Audit-Authentication.md`** dan tidak dihitung ulang di sini.
- **Dependensi:** temuan supply chain yang sama dengan **H-07 pada `Audit-Authentication.md`**. Bagian 9 hanya merangkum paket yang paling relevan dengan signing/verifikasi.
- **Expiry dokumen:** `Document.expiresAt` tidak pernah ditegakkan, juga dicatat sebagai **L-04 pada `Audit-Document.md`**.
- **Audit log:** pola audit yang tidak lengkap dan best-effort juga dicatat sebagai **M-07 pada `Audit-Document.md`** dan **H-05 pada `Audit-GroupDocument.md`**.

---

## 3. Temuan Kritis

### K-01 - Endpoint personal dapat menandatangani dokumen grup/paket di luar workflow dan menandainya completed

**Kategori:** Broken access control / integritas bukti tanda tangan  
**Severitas:** Kritis  
**Komponen:** `src/routes/signatureRoutes.js`, `src/controllers/signatureController.js`, `src/application/documents/DocumentSignatureUseCases.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `src/repository/prisma/PrismaVersionRepository.js`, `src/domain/GroupDocumentPolicy.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/application/packages/PackageUploadUseCases.js`, `src/application/packages/PackageSigningUseCases.js`

**Bukti:**

- Route personal hanya memakai `authMiddleware` dan `requireIdempotencyKey` (`signatureRoutes.js:19-24`). Tidak ada guard scope dokumen, pemeriksaan `groupId`, `type`, role grup, status signer, atau status paket.
- `_loadPersonalSigningContext` memuat versi dengan `versionRepository.findById` lalu hanya membandingkan `document.userId` dengan user yang login (`DocumentSignatureUseCases.js:183-201`). Tidak ada pemeriksaan `document.deletedAt`, `expiresAt`, `groupId`, `type`, `status`, atau `currentVersionId`.
- Satu-satunya pemeriksaan lifecycle adalah `document.status === DocumentStatus.COMPLETED` (`DocumentSignatureUseCases.js:92-95`). Status `pending`, `draft`, `finalizing`, `archived`, dan `expired` semuanya lolos.
- `_persistSignedVersionAtomically` membuat versi baru lalu secara unconditional menetapkan `currentVersionId`, `status: completed`, dan `signedFileUrl` (`DocumentSignatureUseCases.js:420-441`). Tidak ada pemeriksaan bahwa dokumen adalah dokumen personal atau bahwa workflow grup/paket sudah selesai.
- `_buildPersonalSignatureRows` menyalin `documentVersionId` yang diminta ke seluruh baris signature tanpa memeriksa tipe/scope dokumen (`DocumentSignatureUseCases.js:232-249`).
- Dokumen grup dibuat dengan `userId` = uploader dan `groupId` = grup (`PrismaDocumentRepository.js:286-313`). Siapa pun yang menjadi anggota grup boleh mengunggah (`GroupDocumentPolicy.js:23-29`); role tidak dibatasi pada uploader/admin.
- Finalisasi grup yang sah mensyaratkan uploader/admin, tidak ada signer `PENDING`, tidak ada signer `REJECTED`, dan minimal satu signature grup final (`GroupDocumentFinalizationUseCases.js:26-51`). Jika dokumen sudah `completed`, finalisasi langsung mengembalikan respons "already completed" (`:28-31`).
- Dokumen item paket dibuat oleh `createWithFirstVersion` dengan `type = "PackageItem"` dan `userId` = pemilik paket (`PackageUploadUseCases.js:199-205`). Saat `signPackage`, item yang sudah `completed` dilewati dan dianggap sukses (`PackageSigningUseCases.js:162-169`), lalu paket ditandai `completed` (`:197-198`).
- Karena endpoint personal membuat signature dan versi final sendiri, dokumen grup/paket dapat memperoleh status `completed` tanpa signature grup/paket yang sesuai, tanpa audit action grup/paket, dan tanpa memenuhi syarat finalisasi workflow-nya.

**Skenario serangan:**

1. Anggota grup G mengunggah dokumen grup D dengan signer A dan B. Dokumen berstatus `pending` dan memiliki dua signer yang belum menandatangani.
2. Anggota yang sama memanggil `POST /api/signatures/personal` dengan `documentVersionId` versi pertama D.
3. Pemeriksaan kepemilikan lolos karena ia adalah uploader (`document.userId`), dan pemeriksaan status lolos karena status bukan `completed`.
4. PDF ditandatangani, versi baru dibuat, dan D diubah menjadi `completed` dengan `currentVersionId` baru.
5. A dan B tidak pernah menandatangani. Saat admin/uploader memanggil finalisasi grup, `GroupDocumentFinalizationUseCases` melihat D sudah `completed` dan mengembalikan "already completed" tanpa memeriksa signer yang masih `PENDING`.
6. Varian paket: pemilik paket menandatangani item paket lewat endpoint personal. Saat `signPackage` dijalankan, item tersebut dilewati sebagai sudah selesai; paket tetap ditandai `completed` meskipun tidak memiliki signature paket untuk item itu.

**Dampak:**

- Kontrol persetujuan grup dan paket dapat dilewati sepenuhnya. Dokumen dapat tampil sebagai "selesai" tanpa persetujuan signer yang diwajibkan.
- Bukti legal menjadi menyesatkan: status dokumen, audit trail personal, dan signature grup/paket tidak konsisten.
- Segregasi tugas antar-role grup hilang; anggota dengan hak upload dapat menyelesaikan dokumennya sendiri.
- Paket dapat selesai dengan item yang tidak memiliki signature paket, sehingga verifikasi per item dan status paket saling bertentangan.
- Fitur "Single Document" menjadi jalur alternatif untuk menyelesaikan dokumen yang seharusnya hanya dapat diselesaikan lewat Group Document atau Package Document.

**Perbaikan:**

- Tegakkan scope di endpoint personal: hanya izinkan dokumen personal (`groupId == null` dan `type` bukan `PackageItem`), atau delegasikan dokumen grup/paket ke use case workflow masing-masing.
- Jika personal signing untuk dokumen grup tetap dibutuhkan, panggil policy grup yang memeriksa keanggotaan saat ini, role, signer yang ditugaskan, status `PENDING`/`FINALIZING`, dan larang penandaan `completed` sebelum finalisasi grup.
- Tambahkan pemeriksaan `type`, `groupId`, `status`, `deletedAt`, dan `expiresAt` di `_loadPersonalSigningContext`, bukan hanya `userId`.
- Jangan biarkan endpoint personal mengubah `Document.status` menjadi `completed` untuk dokumen yang memiliki `groupId` atau `type = PackageItem`.
- Tambahkan regression test: anggota grup menandatangani lewat endpoint personal harus ditolak; item paket tidak boleh dianggap selesai oleh `signPackage` hanya karena sudah `completed` di luar paket.

**Verifikasi perbaikan:**

- `POST /api/signatures/personal` untuk dokumen grup mengembalikan 403/409 dan tidak membuat versi baru.
- Dokumen grup tetap `pending` dan signer lain tetap wajib menandatangani.
- `POST /api/signatures/personal` untuk `PackageItem` ditolak; `signPackage` tetap membuat signature paket dan tidak melewati item.
- Audit trail dan audit log menunjukkan action grup/paket yang benar, bukan `SIGN_DOCUMENT_PERSONAL`.

---

### K-02 - Signature personal tetap menempel pada versi sumber; verifikasi memakai hash dokumen asli sehingga file bertanda tangan dinyatakan INVALID

**Kategori:** Integritas bukti tanda tangan / kesalahan verifikasi  
**Severitas:** Kritis  
**Komponen:** `src/application/documents/DocumentSignatureUseCases.js`, `src/repository/prisma/PrismaSignatureRepository.js`, `src/repository/prisma/PrismaVersionRepository.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/application/verification/VerificationHelper.js`, `src/workers/signingOutcomeHandlers.js`

**Bukti:**

- Baris signature dibuat sebelum PDF final, dengan `documentVersionId` = versi sumber yang belum ditandatangani (`DocumentSignatureUseCases.js:119-127`; `PrismaSignatureRepository.js:100` dan `:23`).
- Setelah PDF berhasil, `_persistSignedVersionAtomically` membuat **DocumentVersion baru** dengan `url` = PDF bertanda tangan, `hash` = `signedFileHash`, dan `signedFileHash` = hash PDF final, lalu mengubah `Document.currentVersionId` ke versi baru (`DocumentSignatureUseCases.js:420-441`).
- Tidak ada kode yang memindahkan `SignaturePersonal.documentVersionId` ke versi baru. `PrismaSignatureRepository.update` hanya mengubah posisi, gambar, consent, method, status, access code, dan retry; tidak menerima `documentVersionId` (`PrismaSignatureRepository.js:214-249`). Pencarian di `src` tidak menemukan reassignment signature ke versi final.
- Jalur worker melakukan hal yang sama: versi baru dibuat dari `documentVersionId` sumber (`signingOutcomeHandlers.js:141-149`), lalu dokumen diubah ke versi baru (`:154-159`), tanpa memindahkan signature.
- `findByIdForVerification` membaca relasi `documentVersion` dari baris signature, yaitu versi sumber (`PrismaSignatureRepository.js:165-175`). Field yang dipilih adalah `url`, `hash`, dan `signedFileHash` versi sumber.
- `extractStoredHash` mengembalikan `docVersion.signedFileHash || docVersion.hash` (`VerificationHelper.js:30-33`). Karena versi sumber tidak memiliki `signedFileHash`, yang dipakai adalah hash PDF **asli yang belum ditandatangani**.
- `verifyUploadedFile` menghitung SHA-256 file yang diunggah dan membandingkannya dengan `storedHash` tersebut (`VerificationQueryUseCases.js:51-65`). `formatVerificationMetadata` juga mengembalikan `storedFileHash` dan `originalDocumentUrl` dari versi sumber (`VerificationHelper.js:70-82`).
- Akibatnya, untuk signing yang **berhasil** sekalipun:
  - PDF bertanda tangan tidak cocok dengan hash versi sumber dan dinyatakan `INVALID`;
  - PDF asli tanpa tanda tangan cocok dengan hash versi sumber dan dinyatakan `VALID`.
- `Document.signedFileUrl` dan `currentVersionId` menunjuk ke PDF bertanda tangan, tetapi verifikasi tidak memakai `currentVersionId` atau `signedFileUrl`; verifikasi tetap memakai baris signature di versi lama.

**Skenario serangan:**

1. Pengguna menandatangani dokumen D. Respons berisi `versionId` baru, `url` PDF bertanda tangan, dan QR/verification URL untuk signature personal.
2. Verifier memindai QR lalu mengunggah PDF bertanda tangan ke `POST /api/signatures/verify-file`.
3. Server membandingkan hash PDF bertanda tangan dengan `DocumentVersion.hash` versi sumber (PDF asli), sehingga mengembalikan `INVALID (Hash Mismatch)`.
4. Verifier mengunggah PDF asli yang belum ditandatangani. Hash-nya cocok dengan versi sumber, sehingga server mengembalikan `VALID`.
5. Pihak yang memegang PDF asli dapat mengklaim bahwa dokumen itu adalah dokumen yang terverifikasi, meskipun tidak memiliki tanda tangan visual maupun kriptografis.

**Dampak:**

- Fungsi utama verifikasi tanda tangan salah total: file yang benar ditolak, file yang salah diterima.
- Bukti legal dan audit trail tidak dapat dipertanggungjawabkan; hash yang dipublikasikan adalah hash dokumen asli, bukan hash dokumen final.
- Penyerang tidak perlu memalsukan PDF bertanda tangan; cukup menyajikan PDF asli dan mendapatkan status `VALID`.
- Integrasi pihak ketiga yang memercayai endpoint verifikasi akan mengambil keputusan berdasarkan hasil yang terbalik.
- Backfill diperlukan karena data lama juga menyimpan signature pada versi sumber.

**Perbaikan:**

- Ubah urutan persist: buat `DocumentVersion` final terlebih dahulu, lalu buat signature dengan `documentVersionId` = versi final, semuanya dalam satu transaksi; atau tambahkan kolom eksplisit `signedVersionId`/`finalVersionId` pada signature.
- Verifikasi harus membaca versi final yang ditunjuk signature, bukan versi sumber. Gunakan `signedVersionId` atau `Document.currentVersionId` yang sudah divalidasi.
- Jangan pernah fallback ke `DocumentVersion.hash` untuk signature yang diklaim final. Jika `signedFileHash` tidak ada, kembalikan `PENDING`/`UNVERIFIED`, bukan `REGISTERED`.
- Backfill data lama: hubungkan signature ke versi final berdasarkan `Document.currentVersionId` dan waktu signing, atau tandai data yang tidak dapat direkonsiliasi.
- Tambahkan test end-to-end: setelah signing sync dan job, PDF bertanda tangan harus `VALID`, PDF asli harus `INVALID`, dan `storedFileHash` yang dikembalikan harus sama dengan hash PDF final.

**Verifikasi perbaikan:**

- `GET /api/signatures/verify/:signatureId` menampilkan hash versi final, bukan hash versi sumber.
- `POST /api/signatures/verify-file` dengan PDF bertanda tangan mengembalikan `VALID`.
- `POST /api/signatures/verify-file` dengan PDF asli mengembalikan `INVALID`.
- Test sync dan job sama-sama lulus; tidak ada signature yang masih menunjuk versi sumber setelah finalisasi.

---

## 4. Temuan Tinggi

### H-01 - Signing tidak memeriksa versi aktif; signing versi lama atau paralel dapat menimpa revisi yang lebih baru

**Kategori:** Integritas data / race condition  
**Severitas:** Tinggi  
**Komponen:** `src/application/documents/DocumentSignatureUseCases.js`, `src/controllers/signatureController.js`, `src/repository/prisma/PrismaVersionRepository.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `src/workers/signingOutcomeHandlers.js`

**Bukti:**

- `documentVersionId` berasal langsung dari body request (`signatureController.js:63`) dan dipakai untuk memuat versi (`DocumentSignatureUseCases.js:189`).
- `_loadPersonalSigningContext` tidak membandingkan `document.currentVersionId` dengan `documentVersionId` yang diminta (`DocumentSignatureUseCases.js:183-201`). Versi lama tetap dapat ditandatangani selama dimiliki user yang sama.
- `_assertPersonalVersionLimit` hanya menghitung jumlah versi dan memeriksa batas 20; tidak memeriksa apakah versi yang diminta masih aktif (`DocumentSignatureUseCases.js:224-230`).
- `PrismaVersionRepository.create` mengunci row dokumen dan menghitung `versionNumber` berikutnya, tetapi tidak memvalidasi bahwa versi sumber adalah versi aktif (`PrismaVersionRepository.js:38-89`).
- `_persistSignedVersionAtomically` selalu membuat versi baru dan menetapkan `currentVersionId` ke versi itu (`DocumentSignatureUseCases.js:420-441`). `PrismaDocumentRepository.update` menerima `currentVersionId` dan `status` tanpa optimistic check (`PrismaDocumentRepository.js:395-441`).
- Dua request paralel dapat sama-sama lolos pemeriksaan `status !== completed` dan batas versi. Row lock hanya membuat nomor versi unik dan berurutan; update `currentVersionId` terakhir tetap menang.
- Jalur worker juga tidak memeriksa versi aktif: `_reusePersonalVersionFromCompletedDocument` hanya bereaksi jika dokumen sudah `completed` (`signingOutcomeHandlers.js:204-224`); jika belum, worker membuat versi baru dari versi sumber (`:141-159`).
- Pada dokumen grup/paket, versi lama yang ditandatangani lewat endpoint personal dapat menimpa revisi terbaru yang dibuat anggota lain.

**Skenario serangan:**

1. Dokumen D memiliki versi v1, v2, dan v3; `currentVersionId` = v3.
2. Pengguna (pemilik atau uploader grup) mengirim `documentVersionId` = v1 ke endpoint personal.
3. Pemeriksaan lolos karena D belum `completed` dan versi masih milik user.
4. PDF ditandatangani dari v1; versi v4 dibuat dari konten v1 dan `currentVersionId` diubah ke v4. Revisi v2/v3 tidak lagi menjadi versi aktif.
5. Sebagai alternatif, dua request paralel menandatangani v1. Keduanya membuat versi baru; signature set dari request yang kalah hilang dari `currentVersionId`.
6. Jika D adalah dokumen grup, status grup dapat berubah menjadi `completed` berdasarkan versi lama.

**Dampak:**

- Revisi dokumen dapat mundur tanpa jejak yang jelas; konten yang sudah disepakati dapat diganti dengan versi lama.
- Satu set signature dapat hilang karena request paralel terakhir menimpa `currentVersionId`.
- Verifikasi dan audit trail dapat merujuk versi yang bukan versi final.
- Pada dokumen grup/paket, konflik versi dapat merusak status workflow dan bukti persetujuan.

**Perbaikan:**

- Tolak signing jika `document.currentVersionId !== documentVersionId` dengan 409 Conflict.
- Gunakan optimistic concurrency: `updateMany` dengan `where: { id, currentVersionId: documentVersionId, status: { not: completed } }`; jika count = 0, rollback dan kembalikan 409.
- Kunci versi sumber dan dokumen dalam transaksi yang sama; jangan hanya mengunci dokumen saat menghitung nomor versi.
- Terapkan aturan yang sama di worker: validasi versi sumber masih aktif sebelum membuat versi final.
- Tambahkan test signing versi lama, dua request paralel, dan signing saat dokumen berubah status.

**Verifikasi perbaikan:**

- Signing v1 saat `currentVersionId` = v3 menghasilkan 409 dan tidak membuat versi/signature baru.
- Dua request paralel hanya menghasilkan satu versi final; request kedua gagal dengan 409.
- `currentVersionId` tidak pernah mundur ke versi lama.
- Worker menolak job yang sumbernya bukan versi aktif.

---

### H-02 - Verifikasi tidak memeriksa status, soft delete, atau finalisasi; baris dari percobaan gagal dianggap terdaftar

**Kategori:** Integritas bukti tanda tangan / information disclosure  
**Severitas:** Tinggi  
**Komponen:** `src/repository/prisma/PrismaSignatureRepository.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/application/verification/VerificationHelper.js`, `src/application/documents/DocumentSignatureUseCases.js`, `src/workers/signingOutcomeHandlers.js`

**Bukti:**

- `findByIdForVerification` tidak memilih `status`, `deletedAt`, `consentText`, `consentTimestamp`, atau status dokumen. Yang dipilih hanya `id`, `signedAt`, `ipAddress`, `accessCode`, `retryCount`, `lockedUntil`, signer, dan versi/dokumen (`PrismaSignatureRepository.js:151-181`).
- `getVerificationDetails` dan `verifyUploadedFile` tidak memeriksa `sig.status`, `sig.deletedAt`, `document.status`, atau apakah signature berada di versi final (`VerificationQueryUseCases.js:20-66`).
- `formatVerificationMetadata` menetapkan `verificationStatus: "REGISTERED"` hanya berdasarkan keberadaan `storedHash` (`VerificationHelper.js:70-82`). Tidak ada pemeriksaan bahwa signature sudah `SIGNED` dan dokumen sudah `completed`.
- Baris signature dibuat dengan default `SIGNED` dan `signedAt` diisi sebelum PDF/finalisasi berhasil (`PrismaSignatureRepository.js:95-98`; `DocumentSignatureUseCases.js:126-127`).
- Jika PDF gagal, `_rollbackSignatures` memanggil `deleteManyByIds` (`DocumentSignatureUseCases.js:454-468`), yang oleh `softDeleteMiddleware` diubah menjadi `updateMany { deletedAt }` (`softDeleteMiddleware.js:104-109`). Baris tetap ada dengan `status = SIGNED` dan `signedAt` terisi.
- Jika job gagal permanen, `signingJobProcessor` hanya menandai job `failed`; tidak ada cleanup signature personal (`signingJobProcessor.js:332-351`; `signingOutcomeHandlers.js:113-168`). Baris pre-created tetap ada.
- `findByIdForVerification` memakai `findUnique`, yang tidak difilter oleh extension soft delete (`softDeleteMiddleware.js:11-12`, `:97-130`).

**Skenario serangan:**

1. Pengguna memulai signing; baris signature dibuat, lalu PDF gagal (misalnya gambar tidak dapat diambil atau worker error).
2. Rollback hanya mengisi `deletedAt`; baris tetap `SIGNED`.
3. Signature ID diketahui dari respons internal, log, job payload, atau history sebelum cleanup.
4. Verifier memanggil `GET /api/signatures/verify/:signatureId` atau `POST /api/signatures/verify-file`. Server mengembalikan `REGISTERED` dan metadata karena tidak memeriksa status/soft delete.
5. Jika `signedFileHash` belum ada, verifikasi memakai hash dokumen asli dan dapat menyatakan file asli `VALID` (lihat K-02).

**Dampak:**

- Signature yang gagal, dibatalkan, atau di-rollback tetap tampil sebagai bukti yang terdaftar.
- Status `SIGNED` tidak dapat dipercaya sebagai penanda finalisasi.
- Verifikasi publik dapat memberi kesan dokumen telah ditandatangani padahal PDF final tidak pernah dibuat.
- Jika signature ID bocor, metadata dan status dapat dienumerasi tanpa batas status.

**Perbaikan:**

- Wajibkan `status = SIGNED`, `deletedAt = null`, dan dokumen/versi final sudah `completed` pada setiap query verifikasi.
- Jangan memakai default `SIGNED` sebelum finalisasi. Gunakan `PENDING`/`DRAFT` sampai PDF dan versi final berhasil dibuat, lalu ubah ke `SIGNED` dalam transaksi yang sama.
- Hapus baris signature secara hard delete saat rollback, atau ubah statusnya menjadi `CANCELLED`/`REJECTED` dan filter status tersebut di semua query.
- Tambahkan cleanup untuk signature orphan saat job gagal permanen.
- Tambahkan test verifikasi untuk signature `PENDING`, `DRAFT`, `REJECTED`, soft-deleted, dan job gagal.

**Verifikasi perbaikan:**

- Signature `PENDING`/`DRAFT`/`REJECTED`/soft-deleted tidak dapat diverifikasi.
- Job gagal tidak meninggalkan signature yang dapat diverifikasi.
- `/verify-file` hanya mengembalikan `VALID` untuk signature final dan dokumen `completed`.

---

### H-03 - Rollback signature memakai soft delete; baris SIGNED yang dibatalkan tetap ditemukan oleh verifikasi

**Kategori:** Integritas data / soft delete bypass  
**Severitas:** Tinggi  
**Komponen:** `src/application/documents/DocumentSignatureUseCases.js`, `src/application/documents/DocumentSignatureJobUseCases.js`, `src/repository/prisma/PrismaSignatureRepository.js`, `src/infrastructure/prisma/softDeleteMiddleware.js`

**Bukti:**

- `_rollbackSignatures` memanggil `signatureRepository.deleteManyByIds(createdIds)` untuk kegagalan PDF maupun kegagalan pasca-PDF (`DocumentSignatureUseCases.js:454-468`; pemanggilan di `:327`, `:386`).
- `cleanupPersonalSignatureRowsAfterJobRace` juga memakai `deleteManyByIds` (`DocumentSignatureJobUseCases.js:141-151`).
- `deleteManyByIds` memakai `prisma.signaturePersonal.deleteMany` (`PrismaSignatureRepository.js:267-279`).
- `softDeleteMiddleware` mengubah `deleteMany` pada `signaturePersonal` menjadi `updateMany` yang hanya mengisi `deletedAt` (`softDeleteMiddleware.js:104-109`). Baris tidak dihapus dan `status`/`signedAt` tidak diubah.
- Extension hanya menambahkan filter `deletedAt: null` pada `findFirst`, `findMany`, dan `count` (`softDeleteMiddleware.js:110-130`). `findUnique` tidak difilter (`:11-12`).
- `findByIdForVerification` memakai `findUnique` (`PrismaSignatureRepository.js:151-177`), sehingga baris yang sudah di-rollback tetap ditemukan dan dapat diverifikasi.
- Test rollback yang ada hanya memastikan `deleteManyByIds` dipanggil (`__test__/unit/application/documents/DocumentSignatureUseCases.test.js:323-340`); test itu tidak memeriksa efek soft delete atau visibilitas baris setelah rollback.

**Skenario serangan:**

1. Signing gagal setelah `createMany` (misalnya PDF gagal).
2. `_rollbackSignatures` mengisi `deletedAt` pada baris signature, tetapi baris tetap `SIGNED`.
3. Penyerang atau verifier yang mengetahui signature ID memanggil endpoint verifikasi.
4. `findUnique` mengabaikan `deletedAt`; signature dianggap ada dan `REGISTERED`.
5. Karena access code biasanya belum dipasang saat rollback, verifikasi tidak meminta PIN dan metadata langsung terbuka.

**Dampak:**

- Rollback tidak benar-benar membatalkan bukti; baris yang seharusnya tidak ada tetap dapat ditemukan.
- Signature yang gagal dapat disalahgunakan sebagai bukti signing.
- Retry signing dapat menumpuk baris `SIGNED` yang tidak pernah menjadi bagian dari PDF final.
- Audit dan verifikasi tidak dapat membedakan signature final dari signature yang dibatalkan.

**Perbaikan:**

- Gunakan hard delete untuk rollback signature yang belum pernah menjadi bagian dari PDF final, atau ubah `status` menjadi `CANCELLED` dan filter status itu di semua query.
- Jangan mengandalkan `deletedAt` untuk bukti yang sudah memiliki `status = SIGNED`; keduanya harus konsisten.
- Ganti `findByIdForVerification` menjadi query yang secara eksplisit memfilter `deletedAt: null` dan `status: SIGNED`.
- Tambahkan test: setelah rollback, signature tidak ditemukan oleh verifikasi dan tidak muncul di history.
- Audit setiap rollback dengan alasan dan daftar signature yang dibatalkan.

**Verifikasi perbaikan:**

- Setelah PDF gagal, tidak ada baris signature yang dapat diverifikasi.
- `GET /api/signatures/verify/:id` untuk signature rollback mengembalikan 404.
- Retry signing tidak menemukan signature lama sebagai bukti final.
- Test rollback memeriksa status dan visibility, bukan hanya pemanggilan repository.

---

### H-04 - `/verify-file` melewati lockout PIN; access code hanya 24 bit dan disimpan plaintext

**Kategori:** Brute force / perlindungan access code  
**Severitas:** Tinggi  
**Komponen:** `src/routes/signatureRoutes.js`, `src/controllers/signatureController.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/application/verification/VerificationCommandUseCases.js`, `src/infrastructure/pdf/PdfService.js`, `prisma/schema.prisma`

**Bukti:**

- `/verify-file` hanya memakai `verificationRateLimiter` 30 request/menit per IP dan Multer (`signatureRoutes.js:63-68`; `rateLimitMiddleware.js:163-172`).
- `verifyUploadedSignature` langsung memanggil `searchVerifyFile` dan tidak memiliki pengecekan `lockedUntil`, `retryCount`, atau lockout berbasis Redis (`signatureController.js:194-221`).
- `verifyUploadedFile` membandingkan `sig.accessCode` dengan `inputAccessCode` secara langsung (`VerificationQueryUseCases.js:43-49`). Jika salah, ia hanya mengembalikan `{ isLocked: true, message: "PIN diperlukan." }`; tidak menaikkan `retryCount`, tidak mengisi `lockedUntil`, dan tidak menolak request berikutnya.
- Jalur unlock yang benar memiliki lockout: database menaikkan `retryCount`, mengunci 30 menit setelah 3 kegagalan (`VerificationCommandUseCases.js:27-39`), dan controller menambahkan Redis 5 kegagalan/15 menit (`signatureController.js:143-182`). Lockout ini tidak berlaku pada `/verify-file`.
- Access code dibuat dengan `crypto.randomBytes(3).toString("hex").toUpperCase()` (`PdfService.js:201-219`), yaitu 6 karakter hex atau 24 bit (16.777.216 kemungkinan).
- Access code disimpan plaintext di `SignaturePersonal.accessCode` (`schema.prisma:266`) dan dikembalikan pada respons signing (`DocumentSignatureUseCases.js:377-382`; `signingOutcomeHandlers.js:285-289`).
- Access code hanya dipasang pada signature pertama (`DocumentSignatureUseCases.js:333-335`; `signingOutcomeHandlers.js:151-152`), sehingga signature lain dalam batch yang sama tidak memiliki PIN.

**Skenario serangan:**

1. Penyerang memperoleh signature ID dari QR yang difoto, tautan verifikasi, atau log.
2. Penyerang mengirim `POST /api/signatures/verify-file` berulang kali dengan file PDF sembarang dan tebakan access code.
3. Karena tidak ada lockout per signature, hanya rate limit 30/menit per IP, penyerang dapat melanjutkan tanpa batas waktu.
4. Dengan 24 bit ruang kunci, satu IP membutuhkan sekitar 388 hari pada 30 tebakan/menit, tetapi 100 IP paralel menurunkannya menjadi beberapa hari; botnet atau proxy pool membuatnya lebih realistis.
5. Setelah PIN benar, penyerang memperoleh metadata lengkap, termasuk signer email/IP dan storage key dokumen.
6. Untuk signature kedua dan seterusnya, PIN tidak diperlukan sama sekali.

**Dampak:**

- Lockout yang dirancang untuk melindungi access code dapat dilewati sepenuhnya.
- Access code 24 bit terlalu pendek untuk melindungi metadata dan bukti tanda tangan.
- Penyimpanan plaintext memperbesar dampak kebocoran database, backup, atau log.
- PIN yang sama dapat dicoba tanpa batas pada endpoint yang berbeda, melemahkan kontrol di endpoint unlock.
- Metadata PII dan storage key dapat diambil setelah PIN berhasil ditebak.

**Perbaikan:**

- Terapkan lockout yang sama pada `/verify-file`: naikkan `retryCount`, isi `lockedUntil`, dan tolak request jika masih terkunci; gunakan Redis untuk membatasi per signature dan per IP.
- Perbesar access code menjadi minimal 8-10 karakter acak (misalnya 40-50 bit) dan gunakan alfabet yang tidak ambigu.
- Simpan access code sebagai hash (misalnya Argon2/bcrypt) dan bandingkan secara constant-time; jangan pernah mengembalikan nilai plaintext dari database.
- Gunakan access code di level versi/dokumen, bukan hanya signature pertama; semua signature dalam satu dokumen harus memakai PIN yang sama.
- Tambahkan test brute force: 3/5 percobaan gagal harus mengunci, baik lewat unlock maupun verify-file, dan signature kedua juga meminta PIN.

**Verifikasi perbaikan:**

- Percobaan PIN salah berulang pada `/verify-file` menghasilkan 429 setelah batas tercapai.
- Lockout berlaku per signature dan tidak dapat di-reset dengan mengganti IP saja.
- Access code baru memiliki entropy yang memadai dan tidak dapat dibaca dari database.
- Signature kedua dalam batch yang sama juga memerlukan PIN.

---

## 5. Temuan Sedang

### M-01 - Idempotency hanya berlaku di job mode; retry jalur sync membuat signature dan versi ganda

**Kategori:** Idempotency / integritas data  
**Severitas:** Sedang  
**Komponen:** `src/routes/signatureRoutes.js`, `src/controllers/signatureController.js`, `src/application/documents/DocumentSignatureUseCases.js`, `src/application/documents/DocumentSignatureJobUseCases.js`, `src/middleware/requireIdempotencyKey.js`

**Bukti:**

- `requireIdempotencyKey` adalah middleware conditional: header hanya wajib saat `SIGNING_JOB_ENABLED=true`; saat fitur mati, header hanya di-parse bila client mengirimkannya (`requireIdempotencyKey.js:63-86`).
- `addPersonalSignature` hanya memakai idempotency di cabang job (`DocumentSignatureUseCases.js:99-114`). Jalur sync langsung membangun row dan memanggil `createMany` (`DocumentSignatureUseCases.js:119-126`), lalu `_executePersonalSigningSync` (`DocumentSignatureUseCases.js:164-174`), tanpa memeriksa key.
- Controller meneruskan `req.idempotencyKey` ke service (`signatureController.js:72-80`), tetapi service tidak memakainya di jalur sync.
- Tidak ada `runIdempotentRequest`, tabel request, atau pengecekan versi final di jalur sync. Setiap retry membuat versi baru melalui `_persistSignedVersionAtomically` (`DocumentSignatureUseCases.js:420-444`).
- Batas 20 versi (`DocumentSignatureUseCases.js:224-230`) membuat retry berulang dapat menghabiskan kuota revisi dan mengunci pengguna dari signing berikutnya.
- Signature dari percobaan sebelumnya tetap menempel pada versi sumber dan tidak dibersihkan karena rollback hanya terjadi saat error, bukan saat request sukses yang diulang (lihat H-02 dan H-03).

**Skenario serangan:**

1. Pengguna mengirim `POST /api/signatures/personal` tanpa `SIGNING_JOB_ENABLED`; request pertama berhasil dan respons hilang karena timeout jaringan.
2. Klien mengulang request yang sama. Karena jalur sync tidak memakai idempotency, server membuat signature dan versi final kedua dari versi sumber yang sama.
3. Pengguna atau integrasi menerima dua `versionId` berbeda untuk satu niat signing; versi pertama tetap ada dan dapat diverifikasi.
4. Pengulangan beberapa kali menghabiskan batas 20 versi; signing berikutnya ditolak `Batas revisi dokumen tercapai`.

**Dampak:**

- Satu niat signing menghasilkan beberapa versi dan beberapa set signature.
- Audit trail dan history menampilkan signing ganda yang tidak pernah dilakukan pengguna.
- Kuota versi habis karena retry, bukan karena revisi konten.
- Integrasi yang memakai `Idempotency-Key` mendapat rasa aman palsu saat job mode dimatikan.

**Perbaikan:**

- Wajibkan `Idempotency-Key` untuk semua mode signing, bukan hanya job mode, atau simpan record request di database/Redis untuk jalur sync.
- Terapkan pemeriksaan idempotency sebelum `createMany`, dengan fingerprint yang mencakup `documentVersionId`, signature, dan opsi audit.
- Kembalikan hasil yang sama (`versionId`, `url`, `accessCode`) untuk key dan payload yang sama; tolak payload berbeda dengan 409.
- Gunakan unique constraint pada `(userId, idempotencyKey)` dan status request (in-flight/selesai/gagal).
- Tambahkan test retry sync, retry job, payload berbeda, dan Redis/database down.

**Verifikasi perbaikan:**

- Dua request identik dengan key yang sama hanya menghasilkan satu versi dan satu set signature.
- Request dengan key sama tetapi payload berbeda menghasilkan 409.
- Retry setelah respons hilang mengembalikan `versionId` yang sama.
- Tidak ada penambahan versi saat retry.

---

### M-02 - Batch signature tidak benar-benar multi-dokumen; semua row memakai documentVersionId pertama dan validasi item longgar

**Kategori:** Integritas data / validasi input  
**Severitas:** Sedang  
**Komponen:** `src/controllers/signatureController.js`, `src/application/documents/DocumentSignatureUseCases.js`, `src/repository/prisma/PrismaSignatureRepository.js`, `src/utils/signatureMapper.js`, `src/infrastructure/pdf/PdfManipulationService.js`, `src/docs/swagger/signature.swagger.js`

**Bukti:**

- Swagger menyatakan endpoint mendukung "single atau batch signatures untuk multiple documents" (`signature.swagger.js:12-14`).
- Controller mengambil `documentVersionId` hanya dari elemen pertama (`signatureController.js:63`) dan mengirim seluruh array ke service (`signatureController.js:72-80`).
- `_buildPersonalSignatureRows` memakai parameter `documentVersionId` yang sama untuk setiap row (`DocumentSignatureUseCases.js:232-249`), sehingga `documentVersionId` pada elemen kedua dan seterusnya diabaikan.
- `_loadPersonalSigningContext` hanya memuat versi pertama dan memeriksa kepemilikannya (`DocumentSignatureUseCases.js:90`, `:189-198`); tidak ada pemeriksaan untuk versi lain dalam array.
- `pageNumber`, posisi, dan ukuran disalin mentah (`DocumentSignatureUseCases.js:237-241`), lalu di-`parseFloat` (`PrismaSignatureRepository.js:102-106`). Tidak ada validasi rentang halaman, batas koordinat, atau ukuran minimum/maksimum.
- `PdfManipulationService` melewati signature tanpa gambar/ukuran (`PdfManipulationService.js:113-117`) dan halaman di luar rentang (`PdfManipulationService.js:171-172`) tanpa menggagalkan signing; row tetap tersimpan dan dokumen tetap menjadi `completed`.
- `method` dan `category` berasal dari body (`DocumentSignatureUseCases.js:242-243`). Method invalid diam-diam diganti `canvas` (`PrismaSignatureRepository.js:85-91`), sedangkan category tidak divalidasi.
- Mapping dilakukan setelah `createMany` dan di luar blok `try` (`DocumentSignatureUseCases.js:126-138`). `mapCreatedSignaturesForPdf` melempar error untuk field tidak lengkap atau duplikat (`signatureMapper.js:61-84`, `:118-123`); karena tidak ada rollback pada titik ini, row `SIGNED` tetap ada.

**Skenario serangan:**

1. Klien mengirim `signatures: [{ documentVersionId: A, ... }, { documentVersionId: B, ... }]` karena mengira keduanya akan ditandatangani.
2. Controller memakai `documentVersionId` A untuk seluruh array; dokumen B tidak pernah ditandatangani, tetapi pengguna menerima respons sukses.
3. Alternatif: klien mengirim `pageNumber` 999 atau `width` negatif. Row tersimpan, PDF tidak menampilkan tanda tangan, tetapi dokumen menjadi `completed` dan verifikasi menyatakan signature terdaftar.
4. Alternatif: klien mengirim dua signature dengan kombinasi halaman/posisi/gambar yang sama. `createMany` berhasil, mapper melempar error, dan dua row `SIGNED` tertinggal tanpa PDF final.

**Dampak:**

- Klaim "multi-document signing" tidak benar; pengguna dapat mengira dokumen B ditandatangani padahal tidak.
- Signature di luar halaman atau tanpa gambar tetap dianggap bukti sah.
- Input invalid menghasilkan 500 dan meninggalkan signature orphan, bukan 400 yang aman.
- `category` dapat dipakai untuk menyembunyikan signer dari audit trail (lihat M-03).

**Perbaikan:**

- Tegaskan kontrak: semua item harus memakai `documentVersionId` yang sama, atau proses setiap dokumen secara terpisah dengan konteks versi dan ownership masing-masing.
- Validasi `pageNumber` terhadap jumlah halaman PDF, serta posisi/ukuran terhadap dimensi halaman, sebelum `createMany`.
- Whitelist `method` dan `category`; tolak nilai yang tidak dikenal dengan 400.
- Panggil mapper sebelum `createMany`, atau bungkus `createMany` dan mapping dalam satu blok yang melakukan rollback saat mapping gagal.
- Batasi jumlah signature per request dan kembalikan error validasi yang spesifik.

**Verifikasi perbaikan:**

- Batch dengan dua `documentVersionId` berbeda ditolak atau diproses per dokumen; tidak ada signature yang salah tempel.
- `pageNumber` di luar rentang dan `width`/`height` tidak valid menghasilkan 400 dan tidak membuat row.
- Duplikat signature menghasilkan 400 tanpa row `SIGNED` yang tertinggal.
- `category` selain `signing`/`annotation` ditolak pada endpoint personal.

---

### M-03 - Opsi audit/QR dan category dikendalikan client; audit trail, QR, atau PIN dapat dihilangkan

**Kategori:** Integritas bukti / kontrol klien  
**Severitas:** Sedang  
**Komponen:** `src/controllers/signatureController.js`, `src/application/documents/DocumentSignatureUseCases.js`, `src/infrastructure/pdf/PdfService.js`

**Bukti:**

- `displayQrCode` diambil dari signature pertama dan `auditTrailMode` dari body tanpa whitelist (`signatureController.js:64-65`), lalu diteruskan ke service (`signatureController.js:77`) dan ke PDF (`DocumentSignatureUseCases.js:320-323`).
- `_prepareAuditTrailBeforeSigning` hanya membuat access code dan audit trail bila `options.displayQrCode && options.verificationUrl && auditMode !== "none"` (`PdfService.js:206-217`).
- Jika `auditTrailMode = "none"` atau `displayQrCode = false`, tidak ada access code, QR, atau audit trail; signature tetap dibuat dan PDF tetap final.
- Nilai mode selain `embedded`, `separate`, dan `none` menghasilkan access code tetapi tidak menempelkan audit trail dan tidak membuat file audit (`PdfService.js:212-216`). PDF tidak memiliki QR/audit, tetapi signature memiliki PIN yang tidak diketahui verifier.
- `buildAuditData` hanya memasukkan signer dengan `category === "signing"` (`PdfService.js:191-193`). `category` berasal dari body (`DocumentSignatureUseCases.js:243`) dan tidak divalidasi.
- Tidak ada validasi enum `auditTrailMode` di route, controller, service, atau PDF; pencarian di `src` hanya menemukan nilai default dan penerusan nilai.

**Skenario serangan:**

1. Penandatangan mengirim `auditTrailMode: "none"` dan `displayQrCode: false`.
2. PDF ditandatangani secara kriptografis, tetapi tidak memiliki QR, access code, atau audit trail.
3. Penandatangan mengirim signature kedua dengan `category: "annotation"`; tanda tangan tetap digambar di PDF, tetapi tidak muncul di daftar signer audit trail.
4. Verifier hanya melihat PDF yang tampak sah tanpa bukti audit yang lengkap; akses code tidak pernah ada, sehingga metadata verifikasi terbuka tanpa PIN.

**Dampak:**

- Penandatangan dapat memilih untuk tidak meninggalkan audit trail atau QR/PIN.
- Signer dapat dihilangkan dari audit trail meskipun tanda tangannya terlihat di PDF.
- PDF dengan access code tetapi tanpa QR membuat verifikasi tidak dapat dilakukan oleh pihak yang sah.
- Bukti legal menjadi tidak konsisten dan sulit dipertanggungjawabkan.

**Perbaikan:**

- Jadikan opsi audit sebagai kebijakan server, bukan input client. Untuk personal signing, wajibkan `auditTrailMode: "embedded"` atau `"separate"`.
- Abaikan atau tolak `displayQrCode: false`; selalu buat access code dan QR untuk signature final.
- Whitelist `category`; paksa `signing` untuk endpoint personal dan gunakan `annotation` hanya untuk fitur anotasi yang terpisah.
- Validasi enum dan tolak nilai tidak dikenal dengan 400 sebelum PDF dibuat.
- Catat opsi audit yang dipakai di audit log dan di metadata signature.

**Verifikasi perbaikan:**

- Request dengan `auditTrailMode: "none"` atau nilai tidak dikenal ditolak.
- Request dengan `displayQrCode: false` tetap menghasilkan QR/access code atau ditolak.
- `category: "annotation"` tidak dapat dipakai untuk menghilangkan signer dari audit trail.
- Setiap PDF final memiliki audit trail dan QR yang konsisten dengan access code.

---

### M-04 - Tidak ada rate limit pada signing personal; antrean PDF global dapat dihabiskan

**Kategori:** Denial of service / resource exhaustion  
**Severitas:** Sedang  
**Komponen:** `src/routes/signatureRoutes.js`, `src/app.js`, `src/infrastructure/pdf/PdfService.js`, `src/utils/asyncLimiter.js`, `src/middleware/rateLimitMiddleware.js`

**Bukti:**

- `/personal` hanya memakai `authMiddleware` dan `requireIdempotencyKey` (`signatureRoutes.js:19-24`); tidak ada rate limiter seperti pada upload paket (`rateLimitMiddleware.js:131-140`) atau verifikasi (`rateLimitMiddleware.js:163-172`).
- Tidak ada rate limiter global di `app.js`; middleware global hanya request ID, security header, fingerprint, CORS, parser, CSRF, logger, dan route.
- `PDF_SIGNING_CONCURRENCY` default 1 dan limiter dibuat sekali per proses (`PdfService.js:15-16`, `:31-33`). Antrean `createAsyncLimiter` tidak dibatasi (`asyncLimiter.js:4`, `:21-25`), sehingga request baru terus masuk ke memori.
- Jalur sync menjalankan PDF generation di request path (`DocumentSignatureUseCases.js:316-324`), dan body JSON boleh 10 MB (`app.js:160`) dengan tiap data URI sampai sekitar 700 KB (`SignatureValidator.js:17`, `:51-53`).
- Satu request dapat berisi banyak signature; tidak ada batas jumlah signature per request di controller.

**Skenario serangan:**

1. Pengguna terautentikasi mengirim banyak request signing paralel dengan gambar besar.
2. Setiap request membuat row signature dan masuk ke antrean PDF global.
3. Karena concurrency default 1 dan antrean tidak dibatasi, request pengguna lain menunggu di belakang antrean; memori proses naik dan timeout meningkat.
4. Dengan beberapa akun, penyerang dapat membuat antrean cukup panjang untuk mengganggu seluruh layanan signing.

**Dampak:**

- Seluruh pengguna dapat mengalami keterlambatan atau kegagalan signing.
- Memori dan CPU proses dapat habis; worker/event loop dapat terblokir.
- Request yang menunggu dapat timeout setelah row signature sudah dibuat, meninggalkan orphan yang dapat diverifikasi (lihat H-02).
- Biaya storage dan PDF engine meningkat tanpa kendali.

**Perbaikan:**

- Tambahkan rate limit per user dan per IP pada `/personal`, misalnya 5-10 request/menit dan kuota harian.
- Batasi jumlah signature per request dan ukuran total payload; tolak lebih awal dengan 400/413.
- Batasi panjang antrean PDF dan kembalikan 429/503 saat penuh; tambahkan timeout per job.
- Jadikan job mode sebagai default agar request path tidak menjalankan PDF secara sinkron.
- Tambahkan metrik queue depth, waktu tunggu, dan tingkat kegagalan.

**Verifikasi perbaikan:**

- Request beruntun melewati batas menghasilkan 429.
- Antrean memiliki batas dan tidak tumbuh tanpa henti.
- Request pengguna lain tetap dilayani saat satu pengguna mengirim beban.
- Payload besar atau jumlah signature berlebih ditolak sebelum PDF dibuat.

---

### M-05 - Hanya status completed yang diperiksa; dokumen deleted, expired, archived, finalizing, dan rejected masih dapat ditandatangani

**Kategori:** Lifecycle / integritas status  
**Severitas:** Sedang  
**Komponen:** `src/application/documents/DocumentSignatureUseCases.js`, `src/repository/prisma/PrismaVersionRepository.js`, `src/infrastructure/prisma/softDeleteMiddleware.js`, `prisma/schema.prisma`

**Bukti:**

- Satu-satunya guard lifecycle adalah `document.status === DocumentStatus.COMPLETED` (`DocumentSignatureUseCases.js:93-95`).
- `_loadPersonalSigningContext` hanya memeriksa `document.userId` (`DocumentSignatureUseCases.js:196-198`); tidak memeriksa `deletedAt`, `expiresAt`, `status`, `groupId`, atau `type`.
- `findById` memakai `documentVersion.findUnique` (`PrismaVersionRepository.js:206-212`), dan extension soft delete secara eksplisit tidak memfilter `findUnique` (`softDeleteMiddleware.js:11-12`). Dokumen yang sudah di-soft-delete tetap dapat dimuat dan ditandatangani.
- `DocumentStatus` memiliki `draft`, `pending`, `finalizing`, `completed`, `archived`, `rejected`, dan `expired` (`schema.prisma:602-612`); hanya `completed` yang ditolak.
- `Document.expiresAt` (`schema.prisma:178`) tidak diperiksa di alur personal; pencarian di `DocumentSignatureUseCases.js` tidak menemukan penggunaan `expiresAt`.
- `archived` dan `finalizing` dapat ditandatangani lalu diubah menjadi `completed`, sehingga status arsip dan finalisasi tidak bermakna.

**Skenario serangan:**

1. Dokumen sudah melewati `expiresAt` atau sudah diarsipkan.
2. Pemilik mengirim `POST /api/signatures/personal` dengan versi dokumen tersebut.
3. Guard hanya melihat status bukan `completed`, sehingga signing berjalan; versi baru dibuat dan status diubah menjadi `completed`.
4. Untuk dokumen yang sudah di-soft-delete, row dokumen tetap ada dengan `deletedAt` terisi; `findUnique` tetap menemukannya. Signature dan versi baru dapat dibuat, meskipun dokumen tidak muncul di daftar normal.

**Dampak:**

- Dokumen yang seharusnya kedaluwarsa atau diarsipkan tetap dapat memperoleh tanda tangan baru.
- Dokumen yang sudah dihapus dapat "dihidupkan" sebagian: statusnya menjadi `completed`, tetapi `deletedAt` tetap ada.
- Finalisasi atau arsip yang sedang berjalan dapat bertabrakan dengan signing personal.
- Klaim masa berlaku dan status dokumen tidak dapat diandalkan.

**Perbaikan:**

- Buat satu guard lifecycle terpusat yang hanya mengizinkan status `draft` atau `pending` (dan `rejected` setelah reset eksplisit).
- Tolak `deletedAt != null`, `expiresAt < now`, `archived`, `finalizing`, dan `completed` dengan 409/410.
- Jangan mengandalkan `findUnique`; muat dokumen dengan filter `deletedAt: null` atau periksa field tersebut secara eksplisit.
- Terapkan guard yang sama di jalur job/worker sebelum membuat versi final.
- Tambahkan test untuk setiap status dan untuk dokumen yang di-soft-delete.

**Verifikasi perbaikan:**

- Dokumen expired, deleted, archived, finalizing, dan rejected tidak dapat ditandatangani.
- Tidak ada versi atau signature baru yang dibuat untuk status tersebut.
- Dokumen yang dihapus tetap tidak dapat ditandatangani setelah restore.
- Worker menolak job dengan status sumber yang tidak valid.

---

### M-06 - Audit logging tidak lengkap dan best-effort; kegagalan, rollback, dan akses verifikasi tidak tercatat

**Kategori:** Auditabilitas / bukti  
**Severitas:** Sedang  
**Komponen:** `src/application/documents/DocumentSignatureUseCases.js`, `src/workers/signingOutcomeHandlers.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/application/verification/VerificationCommandUseCases.js`, `src/controllers/signatureController.js`

**Bukti:**

- Audit sukses hanya ditulis setelah versi final tersimpan, di dalam `try/catch` yang menelan error (`DocumentSignatureUseCases.js:351-366`). Action `SIGN_PERSONAL` tidak menyertakan signature ID, version ID, hash, access code, atau opsi audit.
- Worker juga menulis audit secara best-effort dan menelan error (`signingOutcomeHandlers.js:252-264`).
- Jalur gagal tidak menulis audit: rollback (`DocumentSignatureUseCases.js:454-468`), kegagalan PDF (`DocumentSignatureUseCases.js:325-329`), dan kegagalan pasca-PDF (`DocumentSignatureUseCases.js:384-396`) hanya melempar error atau log.
- Verifikasi publik tidak menulis audit. Kegagalan PIN hanya menaikkan `retryCount` (`VerificationCommandUseCases.js:27-39`) dan counter Redis (`signatureController.js:167-168`).
- Tidak ada outbox atau retry; jika `auditService.log` gagal, signing tetap sukses tanpa jejak audit.

**Skenario serangan:**

1. Penyerang mencoba menandatangani dokumen grup lewat endpoint personal (K-01); percobaan yang ditolak atau di-rollback tidak meninggalkan audit.
2. Penyerang menebak PIN lewat `/verify-file` (H-04); percobaan gagal hanya tercatat sebagai counter Redis yang kedaluwarsa, bukan audit jangka panjang.
3. Signing berhasil, tetapi `auditService.log` gagal karena database sibuk; tidak ada retry, sehingga tidak ada catatan bahwa dokumen pernah ditandatangani.

**Dampak:**

- Tidak dapat merekonstruksi siapa menandatangani dokumen/versi mana, kapan, dan dengan opsi apa.
- Percobaan bypass workflow dan brute force PIN sulit dideteksi dan dipelajari.
- Bukti audit tidak dapat diandalkan untuk investigasi insiden atau proses hukum.
- Kegagalan audit tidak terlihat oleh operator karena hanya menjadi log aplikasi.

**Perbaikan:**

- Tulis audit dalam transaksi yang sama dengan perubahan signature/versi, atau gunakan outbox yang di-retry.
- Catat success, failure, rollback, dan verification access dengan actor, document ID, version ID, signature ID, hash, IP, dan hasil.
- Jangan menelan kegagalan audit untuk operasi signing final; minimal kirim ke dead-letter/alert.
- Simpan audit percobaan PIN dan verifikasi dengan retensi yang sesuai, tanpa menyimpan PIN plaintext.
- Tambahkan dashboard/metrik untuk audit failure dan percobaan verifikasi yang mencurigakan.

**Verifikasi perbaikan:**

- Signing sukses, gagal PDF, rollback, dan job gagal semuanya menghasilkan audit.
- Verifikasi dan percobaan PIN menghasilkan audit dengan hasil dan alamat IP.
- Kegagalan audit memicu retry/alert, bukan silent success.
- Audit memuat version ID dan signature ID yang dapat dikorelasikan.

---

### M-07 - Verifikasi publik membocorkan PII dan storage key; access code hanya melindungi signature pertama

**Kategori:** Information disclosure / privasi  
**Severitas:** Sedang  
**Komponen:** `src/application/verification/VerificationHelper.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/repository/prisma/PrismaSignatureRepository.js`, `src/application/documents/DocumentSignatureUseCases.js`, `src/workers/signingOutcomeHandlers.js`, `src/repository/backblaze/BackblazeFileStorage.js`, `src/infrastructure/pdf/PdfService.js`

**Bukti:**

- `formatVerificationMetadata` mengembalikan `signerName`, `signerEmail`, `signerIpAddress`, `signedAt`, `originalDocumentUrl`, dan `storedFileHash` (`VerificationHelper.js:70-82`).
- `findByIdForVerification` memilih email signer, IP, access code, dan `url`/`hash`/`signedFileHash` versi (`PrismaSignatureRepository.js:151-177`).
- `/verify/:signatureId` mengembalikan metadata lengkap jika signature tidak memiliki access code. Jika ada access code, hanya judul yang dikembalikan sebelum PIN (`VerificationQueryUseCases.js:26-37`), lalu metadata lengkap setelah unlock.
- `originalDocumentUrl` adalah `DocumentVersion.url`. Untuk Backblaze, `uploadFile` mengembalikan `filePath` (key objek), bukan signed URL (`BackblazeFileStorage.js:41-55`), dan `_uploadSignedPdf` menyimpan hasil itu (`PdfService.js:276-284`). Key storage ikut terekspos.
- Access code hanya dipasang pada signature pertama (`DocumentSignatureUseCases.js:333-335`; `signingOutcomeHandlers.js:151-152`). Signature lain dalam batch yang sama memiliki `accessCode = null`, sehingga `/verify/:id` dan `/verify-file` membuka metadata mereka tanpa PIN.
- `storedFileHash` dan `originalDocumentUrl` juga dikembalikan pada respons `verify-file` (`VerificationQueryUseCases.js:57-65`).

**Skenario serangan:**

1. Penyerang memperoleh signature ID dari QR yang difoto atau tautan verifikasi.
2. Jika signature tersebut bukan signature pertama, tidak ada access code; server langsung mengembalikan nama, email, IP, waktu tanda tangan, hash, dan storage key.
3. Jika signature pertama, penyerang dapat menebak PIN lewat `/verify-file` tanpa lockout (H-04), lalu memperoleh metadata yang sama.
4. Storage key dapat dipakai untuk mencoba akses langsung ke bucket jika kebijakan bucket salah konfigurasi.

**Dampak:**

- Email, IP address, dan kebiasaan signing pengguna terekspos ke publik.
- Storage key internal dan struktur bucket terekspos.
- Access code tidak melindungi seluruh signature dalam satu dokumen.
- Risiko privasi dan kepatuhan, terutama untuk dokumen dengan signer eksternal.

**Perbaikan:**

- Kembalikan DTO verifikasi minimum: nama yang dimasker, tanpa email/IP, tanpa storage key/URL internal.
- Lindungi seluruh signature dalam satu dokumen/versi dengan access code yang sama, bukan hanya signature pertama.
- Jangan pernah mengembalikan `DocumentVersion.url` mentah; jika file perlu diunduh, gunakan signed URL berumur pendek setelah otorisasi.
- Tambahkan `Cache-Control: no-store` pada semua respons verifikasi (lihat L-01).
- Terapkan rate limit per signature, bukan hanya per IP.

**Verifikasi perbaikan:**

- Respons verifikasi tidak mengandung email, IP, atau storage key.
- Signature kedua dan seterusnya juga meminta PIN.
- URL file yang dikembalikan (jika ada) adalah signed URL berumur pendek, bukan key objek.
- Respons verifikasi tidak di-cache oleh browser/proxy.

---

### M-08 - Finalisasi worker personal tidak atomik; signature sudah SIGNED sebelum PDF dan state parsial dapat tersisa

**Kategori:** Integritas data / atomicity  
**Severitas:** Sedang  
**Komponen:** `src/workers/signingOutcomeHandlers.js`, `src/application/documents/DocumentSignatureUseCases.js`, `src/repository/prisma/PrismaSignatureRepository.js`, `src/repository/prisma/PrismaVersionRepository.js`, `src/repository/prisma/PrismaDocumentRepository.js`

**Bukti:**

- Jalur sync memakai `withTransaction` untuk membuat versi dan mengubah dokumen (`DocumentSignatureUseCases.js:420-444`), tetapi worker melakukan panggilan terpisah: buat versi (`signingOutcomeHandlers.js:141-149`), update access code (`signingOutcomeHandlers.js:151-152`), update dokumen (`signingOutcomeHandlers.js:154-159`), audit (`signingOutcomeHandlers.js:162`), dan cache (`signingOutcomeHandlers.js:165`). Tidak ada transaksi.
- Signature dibuat sebelum PDF dan job dijalankan, dengan default `SIGNED` dan `signedAt` terisi (`DocumentSignatureUseCases.js:119-127`; `PrismaSignatureRepository.js:95-98`).
- Jika update dokumen gagal setelah versi dibuat, retry memakai `signedFileHash` untuk reuse versi (`signingOutcomeHandlers.js:135-139`, `:202-224`), tetapi dokumen bisa tetap belum `completed` dan `currentVersionId` belum berubah.
- Jika update access code gagal, versi dan signature bisa tersimpan tanpa access code yang konsisten. Jika audit gagal, state tetap commit.
- Tidak ada kompensasi atau rollback untuk kegagalan worker; `signingJobProcessor` hanya menandai job gagal. Signature pre-created tidak dibersihkan.

**Skenario serangan:**

1. Worker berhasil membuat `DocumentVersion` final dan mengunggah PDF, lalu database gagal saat update `Document` (misalnya koneksi putus).
2. Job di-retry. Guard `signedFileHash` menemukan versi yang sudah ada dan mengembalikannya, tetapi dokumen masih memiliki `currentVersionId` lama dan status belum `completed`.
3. Pengguna melihat respons sukses dengan versi final, tetapi daftar dokumen masih menampilkan versi lama; signature sudah `SIGNED` meskipun dokumen belum final.
4. Jika access code gagal di-update, respons dapat berisi access code yang tidak tersimpan, atau PDF memiliki QR tetapi verifikasi meminta PIN yang berbeda.

**Dampak:**

- State final tidak konsisten: versi ada, dokumen belum completed, signature sudah SIGNED.
- Retry dapat mengembalikan hasil yang tampak sukses tetapi tidak sesuai state database.
- Access code dan QR dapat tidak cocok.
- Signature orphan dan versi orphan dapat menumpuk; verifikasi dapat menyesatkan (lihat H-02 dan H-03).

**Perbaikan:**

- Bungkus pembuatan versi, update dokumen, update status signature, dan access code dalam satu transaksi dengan row lock pada dokumen.
- Buat signature sebagai `PENDING`/`DRAFT`, lalu ubah ke `SIGNED` hanya setelah PDF dan versi final berhasil di-commit.
- Tambahkan kompensasi/cleanup untuk kegagalan worker, termasuk hard delete signature yang belum final.
- Gunakan state machine job yang eksplisit dan idempotent finalization; jangan mengandalkan urutan panggilan terpisah.
- Tambahkan test injeksi kegagalan di setiap langkah dan retry.

**Verifikasi perbaikan:**

- Kegagalan pada langkah mana pun tidak meninggalkan versi/dokumen/signature dalam state parsial.
- Retry menghasilkan state yang sama dan tidak menduplikasi versi.
- Signature tidak pernah `SIGNED` tanpa PDF final dan `currentVersionId` yang sesuai.
- Access code di respons selalu cocok dengan yang tersimpan dan yang tercetak di PDF.

---

## 6. Temuan Rendah

| ID | Temuan | Bukti | Dampak | Perbaikan |
|---|---|---|---|---|
| L-01 | Response signing dan verifikasi tidak menetapkan `Cache-Control: no-store` | `securityMiddleware.js:26-49` hanya menetapkan CSP, `X-Content-Type-Options`, `X-Frame-Options`, `X-XSS-Protection`, `Referrer-Policy`, dan HSTS; `responseHelper.js:17-25` tidak menambahkan cache header; hanya `authController.js:192-223` yang memakai `no-store` | Access code, URL/key file, hash, email/IP, dan metadata verifikasi dapat tersimpan di cache browser/proxy, terutama di perangkat bersama; tombol back setelah logout masih menampilkan data | Set `Cache-Control: no-store` dan `Pragma: no-cache` untuk seluruh response signing/verifikasi; tambahkan `Vary: Cookie` bila relevan |
| L-02 | Judul dokumen dibuka sebelum PIN diverifikasi | `VerificationQueryUseCases.js:26-37` mengembalikan `documentTitle` ketika signature terkunci (`isLocked: true`) | PIN melindungi metadata verifikasi, tetapi judul yang sensitif tetap bocor; penyerang dapat memetakan dokumen berdasarkan judul | Kembalikan judul generik atau `null` sebelum unlock; hanya kirim judul setelah PIN benar |
| L-03 | Perbandingan access code tidak constant-time | `VerificationQueryUseCases.js:47-49` dan `VerificationCommandUseCases.js:27-39` memakai `!==` pada access code plaintext | Perbedaan waktu dapat menjadi side channel untuk menebak PIN, meskipun di jaringan nyata derau membuatnya sulit; masalah diperbesar oleh PIN 24 bit dan lockout yang bisa dilewati (H-04) | Simpan hash access code (Argon2/bcrypt) dan bandingkan dengan `crypto.timingSafeEqual` pada nilai hash/HMAC; tetap terapkan rate limit dan lockout |
| L-04 | URL gambar tanda tangan mutable dan tidak diikat ke hash | `SignatureValidator.js:29-53` hanya memvalidasi format/ukuran; URL disimpan apa adanya (`DocumentSignatureUseCases.js:236`; `PrismaSignatureRepository.js:107`); gambar di-fetch saat signing (`PdfManipulationService.js:44-62`) dan saat preview audit (`AuditTrailGenerator.js:422-437`) | Penandatangan menyetujui gambar A, tetapi server dapat mengambil gambar B dari URL yang sama sebelum PDF dibuat; setelah signing, URL dapat berubah/kedaluwarsa sehingga bukti tidak dapat direproduksi | Unggah gambar sebagai asset immutable, simpan object key dan SHA-256, embed dari bytes tersimpan, tolak URL eksternal, dan verifikasi hash sebelum signing |
| L-05 | Tidak ada test route/controller/verifikasi; dua test personal signing gagal karena mock stale | `DocumentSignatureUseCases.test.js:50-52` hanya menyediakan `update` pada `mockDocumentRepo`, sedangkan service membutuhkan `withTransaction` (`DocumentSignatureUseCases.js:413-418`); test membangun use case dengan mock itu (`DocumentSignatureUseCases.test.js:113-123`); `package.json:88-91` hanya mengukur `src/application`, `src/domain`, dan `src/controllers` | CI merah dan tidak dapat dijadikan gate; regresi K-01, K-02, H-01 s.d. H-04, dan M-01 s.d. M-08 tidak terdeteksi; logika repository/worker/infrastructure tidak masuk coverage | Perbaiki mock `withTransaction`, perbarui test rollback agar memeriksa soft delete, tambahkan test route/controller/verification, masukkan `src/repository`, `src/workers`, `src/infrastructure`, dan route ke coverage, serta buat regression test untuk setiap temuan |

---

## 7. Kontrol Keamanan yang Sudah Baik

- **Autentikasi endpoint signing:** `/api/signatures/personal` memakai `authMiddleware` sebelum controller (`signatureRoutes.js:19-24`), sehingga signing tidak dapat dilakukan tanpa sesi.
- **Pemeriksaan kepemilikan dasar:** `_loadPersonalSigningContext` membandingkan `document.userId` dengan user yang login memakai `isSameId` (`DocumentSignatureUseCases.js:194-198`), sehingga user lain tidak dapat menandatangani dokumen personal orang lain secara langsung.
- **Consent diisi server-side:** teks consent dan timestamp tidak berasal dari body; keduanya dibangun di `_buildPersonalSignatureRows` (`DocumentSignatureUseCases.js:245-246`) dari `PERSONAL_SIGN_CONSENT_TEXT`.
- **IP dan user agent dicatat:** `auditData` diambil dari request (`signatureController.js:67-70`) dan disimpan pada row signature (`DocumentSignatureUseCases.js:247-248`; `PrismaSignatureRepository.js:117-118`).
- **Validasi gambar tanda tangan:** hanya data URI gambar atau HTTPS yang diterima, dengan batas sekitar 700 KB untuk data URI (`SignatureValidator.js:17`, `:29-53`).
- **Proteksi SSRF dan resource fetch:** URL HTTPS melewati `assertSafeOutboundUrl` dan `safeFetchBuffer` dengan timeout 5 detik serta batas ukuran (`PdfManipulationService.js:50-62`).
- **Signing kriptografis:** PDF ditandatangani dengan sertifikat P12 melalui `PdfCryptographicSigner` (`PdfService.js:87-88`; `PdfSigningCore.js:135-151`), dan hash PDF final dihitung di server (`DocumentSignatureUseCases.js:337`).
- **Finalisasi sync atomik:** pembuatan `DocumentVersion` final dan update `Document.currentVersionId`/`status` dilakukan dalam satu transaksi (`DocumentSignatureUseCases.js:406-444`).
- **Rollback saat PDF gagal:** signature di-rollback dan file yang sudah diunggah dibersihkan (`DocumentSignatureUseCases.js:325-329`, `:384-396`), meskipun mekanisme rollback memiliki cacat soft delete (H-03).
- **Idempotency job berbasis database:** `SigningJob` memiliki unique constraint `(userId, idempotencyKey)` (`schema.prisma:540`, `:567`) dan fingerprint payload (`DocumentSignatureJobUseCases.js:46-76`); `signedFileHash` juga unik (`schema.prisma:212`).
- **Guard reuse worker:** worker memeriksa `resultJson.versionId`, status dokumen yang sudah completed, dan `signedFileHash` sebelum membuat versi baru (`signingOutcomeHandlers.js:120-139`, `:228-240`).
- **Rate limit verifikasi publik:** seluruh endpoint verifikasi memakai 30 request/menit per IP (`rateLimitMiddleware.js:163-172`; `signatureRoutes.js:41-68`).
- **Lockout PIN di jalur unlock:** database menaikkan `retryCount` dan mengunci 30 menit setelah 3 kegagalan (`VerificationCommandUseCases.js:27-39`); controller menambahkan pembatas Redis 5 kegagalan/15 menit (`signatureController.js:143-182`).
- **Access code tidak dikembalikan di metadata verifikasi:** `formatVerificationMetadata` tidak menyertakan `accessCode` (`VerificationHelper.js:70-82`), meskipun field itu dipilih untuk pengecekan.
- **Soft delete untuk daftar dan hitungan:** extension menambahkan filter `deletedAt: null` pada `findFirst`, `findMany`, dan `count` (`softDeleteMiddleware.js:11`, `:110-123`), sehingga signature yang di-soft-delete tidak muncul di daftar normal.
- **Cleanup path aman:** `StorageCleaner` hanya mengizinkan prefix `signed-documents/`, `documents/`, `images/`, dan `temp/`, serta menolak traversal dan absolute path (`StorageCleaner.js:4-21`).
- **Audit trail uploader terpusat:** upload file audit trail dipusatkan di `AuditTrailUploader` dengan path `audit-trails/<userId>/<random>.pdf` dan error handling best-effort (`AuditTrailUploader.js:17-57`).
- **Cache invalidation:** setelah signing, cache daftar dokumen user diinvalidasi (`DocumentSignatureUseCases.js:368-375`).
- **Row signature dibangun dari whitelist:** `_buildPersonalSignatureRows` hanya menyalin field yang diperlukan dan tidak menerima `status`, `accessCode`, atau `currentVersionId` dari body (`DocumentSignatureUseCases.js:232-249`), sehingga tidak ada mass assignment langsung ke field final.

---

## 8. Hasil Pengujian

### 8.1 Unit Test Terarah

Perintah:

```powershell
npx jest --coverage=false --no-colors __test__/unit/application/documents/DocumentSignatureUseCases.test.js __test__/unit/application/documents/DocumentSignatureJobUseCases.test.js __test__/workers/signingOutcomeHandlers.test.js
```

Hasil:

```text
Test Suites: 1 failed, 2 passed, 3 total
Tests:       2 failed, 18 passed, 20 total
```

Rincian per suite:

| Suite | Test | Lulus | Gagal | Penyebab utama |
|---|---:|---:|---:|---|
| `__test__/unit/application/documents/DocumentSignatureUseCases.test.js` | 9 | 7 | 2 | `mockDocumentRepo` hanya menyediakan `update` (`:50-52`), sedangkan `_persistSignedVersionAtomically` mewajibkan `withTransaction` (`DocumentSignatureUseCases.js:413-418`) |
| `__test__/unit/application/documents/DocumentSignatureJobUseCases.test.js` | 10 | 10 | 0 | - |
| `__test__/workers/signingOutcomeHandlers.test.js` | 1 | 1 | 0 | - |

Pesan kegagalan utama:

```text
[DocumentSignatureUseCases] documentRepository.withTransaction wajib tersedia untuk menjamin atomicity persist signed version.
```

### 8.2 Interpretasi

- Dua kegagalan berasal dari **contract drift pada mock**, bukan bukti langsung regresi runtime: service sudah memindahkan persistensi versi ke `withTransaction`, tetapi test masih memakai mock lama yang hanya memiliki `update`.
- Meskipun demikian, suite yang merah adalah risiko rilis: CI tidak dapat dijadikan gate, dan regresi keamanan baru dapat lolos tanpa terdeteksi.
- Test yang lulus tidak membuktikan tidak ada K-01, K-02, H-01 s.d. H-04, atau M-01 s.d. M-08. Test personal signing yang ada berfokus pada happy path, validasi gambar, retry, dan already-completed; tidak menguji otorisasi scope, versi aktif, soft delete, atau arah hash verifikasi.
- Test rollback yang ada hanya memastikan `deleteManyByIds` dipanggil (`DocumentSignatureUseCases.test.js:323-340`); test itu tidak memeriksa bahwa baris benar-benar tidak dapat diverifikasi setelah rollback.

### 8.3 Celah Test

- Tidak ada test untuk `signatureRoutes`, `signatureController`, `VerificationQueryUseCases`, `VerificationHelper`, `VerificationCommandUseCases`, atau `PrismaSignatureRepository.findByIdForVerification`.
- Tidak ada test yang mereproduksi K-02: PDF bertanda tangan harus `VALID` dan PDF asli harus `INVALID`.
- Tidak ada test yang memverifikasi signature menunjuk versi final setelah signing sync maupun job.
- Tidak ada test untuk K-01: dokumen grup/paket yang ditandatangani lewat endpoint personal.
- Tidak ada test untuk H-01: signing versi lama atau dua request paralel.
- Tidak ada test untuk H-03: efek soft delete setelah rollback dan visibilitas `findUnique`.
- Tidak ada test untuk H-04: lockout `/verify-file`, entropy access code, atau PIN pada signature kedua.
- Tidak ada test untuk M-01: retry sync dengan key yang sama.
- Tidak ada test untuk M-02: batch dengan beberapa `documentVersionId`, halaman di luar rentang, atau mapper gagal setelah `createMany`.
- Tidak ada test untuk M-03: `auditTrailMode: "none"`, `displayQrCode: false`, atau `category: "annotation"`.
- Tidak ada test untuk M-08: injeksi kegagalan pada setiap langkah finalisasi worker.
- `collectCoverageFrom` di `package.json:88-91` hanya mencakup `src/application/**`, `src/domain/**`, dan `src/controllers/**`; `src/repository/**`, `src/workers/**`, `src/infrastructure/**`, dan route tidak diukur, padahal sebagian besar logika K-02, H-03, dan M-08 berada di sana.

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

Temuan ini **sama dengan H-07 pada `Audit-Authentication.md`** dan tidak diberi ID baru di dokumen ini. Tabel berikut memetakan seluruh paket pada snapshot agar relevansi dengan modul tanda tangan personal terlihat.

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

Dampak untuk modul tanda tangan personal:

- `@signpdf/*`, `pdfkit`, `pdfjs-dist`, `sharp`, dan `canvas` berada di jalur pembuatan, penandatanganan, dan render PDF; kerentanan di paket ini dapat memengaruhi finalisasi, kualitas PDF, atau memori proses.
- `multer` berada di jalur upload PDF untuk `/verify-file` (`signatureRoutes.js:63-68`).
- `node-forge` dan `crypto-js` terkait kriptografi dan sertifikat; `@signpdf/signer-p12` menangani P12.
- `proxy-addr` dan `ip-address` relevan dengan penentuan IP pada rate limit dan audit; kesalahan parsing IP dapat melemahkan lockout atau membuat audit IP tidak akurat.
- `body-parser` dan `follow-redirects` berada di jalur parsing request dan fetch eksternal.
- `prisma` dan `@prisma/config` memengaruhi layer database, migrasi, dan query; `tar`, `@mapbox/node-pre-gyp`, serta `deepmerge-ts` adalah dependensi transitif yang tetap perlu dipantau.

Rekomendasi:

- Upgrade paket yang memiliki fix, terutama `multer`, `pdfjs-dist`, `proxy-addr`, `tar`, `body-parser`, dan `follow-redirects`.
- Isolasi `@signpdf`, `pdfkit`, `pdfjs-dist`, `sharp`, dan `canvas` di worker dengan resource limit, sandbox, dan timeout.
- Jalankan `npm audit` di CI dan review manual untuk paket tanpa fix.
- Jangan mengekspos error parser PDF atau stack trace ke client.
- Pantau advisory baru untuk `@signpdf/*`, `node-forge`, dan `crypto-js` karena tidak ada fix otomatis pada snapshot ini.

---

## 10. Rencana Remediasi

### P0 - Hari Ini

1. **K-01:** Tegakkan scope di endpoint personal. Hanya izinkan dokumen personal (`groupId == null`, `type` bukan `PackageItem`) atau delegasikan ke workflow grup/paket. Jangan biarkan endpoint personal menetapkan `status = completed` untuk dokumen grup/paket.
2. **K-02:** Ikat signature ke versi final. Buat versi final terlebih dahulu lalu buat signature dengan `documentVersionId` versi final, atau tambahkan `signedVersionId`. Verifikasi harus memakai `signedFileHash` versi final, bukan `hash` versi sumber.
3. **H-01:** Tolak signing jika `document.currentVersionId !== documentVersionId`; gunakan optimistic lock/row lock dan kembalikan 409 jika versi berubah.
4. **H-02 dan H-03:** Filter verifikasi dengan `status = SIGNED`, `deletedAt = null`, dan dokumen/versi final. Ganti rollback `deleteMany` menjadi hard delete atau status `CANCELLED` yang difilter; jangan memakai `findUnique` tanpa filter.
5. **H-04:** Terapkan lockout yang sama pada `/verify-file`, perbesar entropy access code, simpan sebagai hash, dan lindungi seluruh signature dalam dokumen dengan PIN yang sama.

### P1 - 1-3 Hari

6. **M-01:** Wajibkan idempotency di semua mode signing dan terapkan pada jalur sync, bukan hanya job.
7. **M-02:** Tolak batch dengan `documentVersionId` berbeda atau proses per dokumen; validasi halaman/geometri; whitelist `method`/`category`; rollback jika mapper gagal.
8. **M-03:** Jadikan opsi audit sebagai kebijakan server; wajibkan audit trail/QR dan paksa `category = signing` untuk endpoint personal.
9. **M-04:** Tambahkan rate limit per user/IP, batas jumlah signature/payload, batas antrean PDF, dan timeout.
10. **M-05:** Buat guard lifecycle terpusat yang menolak deleted, expired, archived, finalizing, rejected, dan completed.
11. **M-08:** Bungkus finalisasi worker dalam satu transaksi; buat signature `PENDING` sampai PDF final; tambahkan kompensasi dan cleanup.

### P2 - 1-2 Minggu

12. **M-06:** Lengkapi audit success/failure/rollback/verification dengan outbox dan retry; jangan menelan kegagalan audit signing final.
13. **M-07:** Kembalikan DTO verifikasi minimum; hilangkan email/IP/storage key; terapkan PIN di level dokumen/versi; tambahkan `Cache-Control: no-store`.
14. **L-01 s.d. L-05:** Tambahkan no-store, sembunyikan judul sebelum PIN, gunakan perbandingan constant-time, buat asset gambar immutable, dan perbaiki test/coverage.
15. **Dependensi:** Upgrade paket yang dapat di-fix; isolasi parser/PDF engine di worker dengan resource limit dan sandbox.
16. **Test/CI:** Perbaiki dua test stale; tambahkan regression test untuk K-01, K-02, H-01 s.d. H-04, dan M-01 s.d. M-08; masukkan repository/worker/infrastructure ke coverage.
17. **Rekonsiliasi data:** Profil data lama untuk K-02; hubungkan signature ke versi final berdasarkan `currentVersionId` dan waktu signing, atau tandai sebagai `UNVERIFIED` jika tidak dapat direkonsiliasi.

---

## 11. Checklist Verifikasi Perbaikan

| ID | Item verifikasi | Status |
|---|---|---|
| K-01 | Dokumen grup/paket tidak dapat ditandatangani lewat `/api/signatures/personal`; status `completed` tidak dapat dibuat tanpa workflow yang sah | [ ] |
| K-02 | PDF bertanda tangan `VALID`, PDF asli `INVALID`, signature menunjuk versi final, dan `storedFileHash` sama dengan hash PDF final | [ ] |
| H-01 | Signing versi lama menghasilkan 409; `currentVersionId` tidak pernah mundur; dua request paralel hanya menghasilkan satu pemenang | [ ] |
| H-02 | Verifikasi menolak signature non-`SIGNED`, soft-deleted, dan dokumen yang belum final; job gagal tidak meninggalkan signature yang dapat diverifikasi | [ ] |
| H-03 | Rollback tidak dapat diverifikasi; hard delete atau `CANCELLED` diterapkan; `findUnique` tidak lagi menjadi bypass | [ ] |
| H-04 | `/verify-file` terkunci setelah percobaan gagal; access code memiliki entropy memadai, disimpan hash, dan berlaku untuk semua signature | [ ] |
| M-01 | Retry sync dengan key sama hanya menghasilkan satu versi; payload berbeda dengan key sama menghasilkan 409 | [ ] |
| M-02 | Batch dengan beberapa `documentVersionId` ditolak atau diproses per dokumen; halaman/geometri invalid menghasilkan 400; mapper gagal tidak meninggalkan row | [ ] |
| M-03 | `auditTrailMode` dan `category` divalidasi server; PDF final selalu memiliki audit trail/QR; signer tidak dapat dihilangkan dari audit | [ ] |
| M-04 | Rate limit dan batas antrean aktif; request berlebih menghasilkan 429/503; pengguna lain tetap terlayani | [ ] |
| M-05 | Dokumen deleted, expired, archived, finalizing, rejected, dan completed tidak dapat ditandatangani | [ ] |
| M-06 | Success, failure, rollback, dan verification tercatat; audit failure memicu retry/alert; audit memuat version/signature ID | [ ] |
| M-07 | Respons verifikasi tidak memuat email/IP/storage key; semua signature dalam dokumen meminta PIN | [ ] |
| M-08 | Finalisasi worker atomik; tidak ada state parsial setelah kegagalan/retry; signature `PENDING` sampai PDF final | [ ] |
| L-01 | Response signing/verifikasi memakai `Cache-Control: no-store` | [ ] |
| L-02 | Judul dokumen tidak dikembalikan sebelum PIN berhasil | [ ] |
| L-03 | Access code dibandingkan secara constant-time pada nilai hash | [ ] |
| L-04 | Gambar tanda tangan immutable dan ter-hash; URL eksternal ditolak; finalisasi gagal jika asset berubah | [ ] |
| L-05 | Seluruh test personal signing lulus; coverage mencakup repository/worker/infrastructure/route; regression test tersedia | [ ] |

---

## 12. Batasan Audit

- Ini **bukan penetration test**. Temuan berbasis review statis, unit test yang ada, dan `npm audit`; K-01, K-02, H-01 s.d. H-04, serta M-01 s.d. M-08 perlu direproduksi di staging dengan data nyata.
- Tidak memeriksa data database produksi, konfigurasi bucket B2/lifecycle, Cloudflare, pipeline CI/CD, atau frontend.
- Authentication, Single Document, Group Management, Group Document, dan Package Document tidak diaudit ulang; temuan yang menyentuhnya di sini hanya yang memakai endpoint, guard, repository, atau pipeline bersama.
- Signing worker, PDF generation, verifikasi rantai sertifikat, dan sandbox parser tidak dianalisis mendalam. Temuan pada area itu terbatas pada apa yang terlihat dari alur personal.
- Tidak ada uji beban atau uji konkurensi nyata terhadap PostgreSQL, B2, atau Redis.
- Unit test yang gagal tidak diperbaiki dalam audit ini; kegagalan dianalisis sebagai contract drift.
- Nomor baris dapat bergeser setelah perubahan kode.
- Prioritas dapat berubah setelah mempertimbangkan konteks bisnis, retensi legal, dan paparan deployment sebenarnya.
- Backfill K-02 memerlukan profiling data lama; dokumen ini tidak menentukan berapa banyak signature yang sudah menunjuk versi sumber.

---

## Lampiran A - Peta File yang Diaudit

| File | Peran |
|---|---|
| `src/routes/signatureRoutes.js` | Definisi endpoint personal dan verifikasi, middleware auth, idempotency, rate limit, dan upload |
| `src/controllers/signatureController.js` | Normalisasi body, audit data, respons, unlock PIN berbasis Redis, dan verifikasi file |
| `src/application/documents/DocumentSignatureUseCases.js` | Alur signing personal sync, validasi, persist versi, rollback, dan audit |
| `src/application/documents/DocumentSignatureJobUseCases.js` | Enqueue job, idempotency, fingerprint payload, dan cleanup signature |
| `src/repository/prisma/PrismaSignatureRepository.js` | `createMany`, lookup verifikasi, access code, update, dan delete |
| `src/repository/prisma/PrismaVersionRepository.js` | Pembuatan versi, pencarian versi, dan `signedFileHash` |
| `src/repository/prisma/PrismaDocumentRepository.js` | Update dokumen dan `withTransaction` |
| `src/repository/backblaze/BackblazeFileStorage.js` | Upload file dan semantik `url` sebagai object key |
| `src/infrastructure/prisma/softDeleteMiddleware.js` | Perilaku soft delete dan bypass `findUnique` |
| `src/infrastructure/pdf/PdfService.js` | Orkestrasi PDF, access code, opsi audit, dan upload |
| `src/infrastructure/pdf/PdfSigningCore.js` | Penandatanganan PDF dengan sertifikat P12 |
| `src/infrastructure/pdf/PdfManipulationService.js` | Fetch gambar, gambar visual, dan skip halaman/gambar invalid |
| `src/infrastructure/pdf/AuditTrailGenerator.js` | Pembuatan audit trail PDF dan preview tanda tangan |
| `src/infrastructure/pdf/AuditTrailUploader.js` | Upload audit trail ke storage |
| `src/infrastructure/storage/StorageCleaner.js` | Safe delete dengan allowlist prefix |
| `src/application/verification/VerificationQueryUseCases.js` | Detail verifikasi, unlock, dan `verify-file` |
| `src/application/verification/VerificationCommandUseCases.js` | Lockout PIN berbasis database |
| `src/application/verification/VerificationHelper.js` | Metadata verifikasi dan pemilihan hash |
| `src/workers/signingOutcomeHandlers.js` | Finalisasi personal di worker dan audit |
| `src/workers/signingJobProcessor.js` | Lifecycle job, retry, dan penandaan gagal |
| `src/utils/signatureMapper.js` | Mapping deterministik input ke row signature |
| `src/domain/SignatureValidator.js` | Validasi format/ukuran gambar tanda tangan |
| `src/config/documentConstants.js` | Consent, category, method, dan status |
| `src/middleware/requireIdempotencyKey.js` | Kewajiban dan parsing header idempotency |
| `src/middleware/rateLimitMiddleware.js` | Rate limit verifikasi dan upload |
| `src/middleware/uploadMiddleware.js` | Multer untuk `/verify-file` |
| `src/container.js` | Wiring dependency signature, PDF, verification, dan worker |
| `src/app.js` | Urutan middleware global, CSRF, dan mount route |
| `prisma/schema.prisma` | Model, enum, unique constraint, index, dan relasi |
| `src/docs/swagger/signature.swagger.js` | Kontrak API yang diklaim ke client |
| `__test__/unit/application/documents/DocumentSignatureUseCases.test.js` | Test personal signing sync |
| `__test__/unit/application/documents/DocumentSignatureJobUseCases.test.js` | Test job personal |
| `__test__/workers/signingOutcomeHandlers.test.js` | Test outcome worker personal |

---

## Lampiran B - Peta Endpoint dan Otorisasi

| Method dan path | Middleware | Guard/otorisasi aktual | Risiko terkait |
|---|---|---|---|
| `POST /api/signatures/personal` | auth, idempotency conditional | Hanya `document.userId`; tidak memeriksa `groupId`, `type`, status lifecycle, versi aktif, atau signer workflow | K-01, K-02, H-01, H-02, M-01, M-02, M-03, M-04, M-05, M-06, M-08 |
| `GET /api/signatures/verify/:signatureId` | verification rate limit | Publik; access code hanya jika signature pertama memilikinya | K-02, H-02, H-03, H-04, M-07, L-01, L-02 |
| `POST /api/signatures/verify/:signatureId/unlock` | verification rate limit | Publik + access code; lockout database/Redis hanya di jalur ini | K-02, H-03, H-04, M-07, L-02, L-03 |
| `POST /api/signatures/verify-file` | verification rate limit, Multer | Publik; access code jika ada; tidak ada lockout | K-02, H-02, H-04, M-07, L-01 |

Catatan: seluruh route tulis juga terkena `csrfValidation` global di `app.js:175`, tetapi binding user pada CSRF memiliki masalah urutan middleware yang dibahas di `Audit-Authentication.md` M-01. Hanya endpoint verifikasi yang memakai rate limiter; `/api/signatures/personal` tidak memilikinya.

