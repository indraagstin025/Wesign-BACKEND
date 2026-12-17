# Laporan Verifikasi Audit Kode

## Ruang lingkup

Laporan ini memverifikasi audit teman terhadap klaim T-01 sampai T-19 dalam `DATABASE_AND_OAUTH_EXECUTION_PLAN.md`, khususnya baris 19 sampai 470. Penilaian memakai source code yang ada pada working tree saat pemeriksaan dilakukan.

Pemeriksaan ini menilai kesesuaian perilaku kode dengan klaim dokumen. Laporan ini tidak menyatakan kepatuhan hukum, keberhasilan OAuth di lingkungan Google, atau perilaku hard delete pada database produksi.

## Kesimpulan

Audit teman secara substansi dapat dijadikan dasar perbaikan. Temuan A1 sampai A4, B1, B5, C1 sampai C3, dan C5 terbukti dari kode. B2 juga tepat sebagai risiko reliabilitas, dengan satu kondisi pada skenario kegagalannya.

Empat bagian perlu dikoreksi atau dipersempit:

1. B3 tepat mengenai akses token user yang telah soft-delete, tetapi invalidasi cache sudah dilakukan oleh use case penghapusan user.
2. B4 tepat mengenai kombinasi foreign key, tetapi endpoint penghapusan versi normal sudah memblokir current version sebelum query delete. Cron juga mencatat error dengan `console.error`.
3. C4 benar secara teknis, tetapi query bermasalah hanya berada pada jalur fallback `createMany`.
4. Perintah verifikasi audit yang memakai awalan `rtk` tidak sesuai dengan script proyek. Gunakan `npm run lint`, `npm test`, dan perintah Prisma secara langsung.

Selain itu, audit tidak mencatat bahwa test suite proyek saat ini gagal. Hal ini bertentangan dengan klaim rencana bahwa seluruh skenario pengujian lulus tanpa regresi.

## Metode verifikasi

Pemeriksaan yang dilakukan:

- Inspeksi statis terhadap repository auth, controller OAuth, middleware, skema Prisma, repository dokumen dan versi, serta use case signing.
- `npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script` untuk memeriksa aksi foreign key yang dibentuk skema.
- `npx prisma validate`.
- `npm run lint`.
- `npm test -- --runInBand`.

Tidak ada source code aplikasi yang diubah.

## Hasil verifikasi per temuan

| ID | Verdict | Bukti dan penilaian |
| --- | --- | --- |
| A1 | Valid | `registerUser` memakai email apa adanya pada lookup dan insert, sedangkan `loginUser` mengubahnya menjadi lowercase dan trim. `forgotPassword` juga memakai email apa adanya. PostgreSQL membedakan casing untuk `TEXT`, sehingga akun dengan casing email berbeda dapat gagal login, gagal menerima reset password, atau diduplikasi oleh login Google. Lihat `src/repository/prisma/PrismaAuthRepository.js:147-164`, `:204-227`, `:617-624`, dan `:764-775`. |
| A2 | Valid | `verifyAndConsumeToken` membaca token, memeriksa `isUsed`, lalu melakukan `update` tanpa kondisi `isUsed: false`. Dua request paralel dapat membaca token yang sama sebelum keduanya mengubahnya. Lihat `PrismaAuthRepository.js:572-614`. |
| A3 | Valid | `createVerificationToken` menyimpan `tokenString` secara langsung. Nilai yang sama dikirimkan dalam URL verifikasi atau reset dan dicari kembali secara langsung. Komentar skema menyebut hash, tetapi implementasinya tidak melakukan hashing. Lihat `PrismaAuthRepository.js:528-561`, `:649-660`, `:700-712`, serta `prisma/schema.prisma:101-115`. |
| A4 | Valid | `GoogleOAuthService.getUserInfo` mengembalikan `isVerified`, tetapi `HandleGoogleCallback` meneruskan profil itu tanpa validasi dan `handleGoogleAuth` menetapkan `isVerified: true`. Lihat `src/infrastructure/auth/GoogleOAuthService.js:160-166`, `src/application/auth/commands/HandleGoogleCallback.js:46-57`, dan `PrismaAuthRepository.js:795-816`. |
| B1 | Valid | Callback OAuth menaruh access token, refresh token, dan pesan error mentah yang sudah di-encode ke query string redirect. Nilai tersebut dapat muncul pada history browser, log, atau header referer sesuai kebijakan browser dan situs tujuan. Lihat `src/controllers/authController.js:199-215`. |
| B2 | Valid dengan catatan | `exchangeCodeForTokens` dibungkus `withNetworkRetry`. Jika Google sudah menerima request pertama tetapi respons jaringan hilang, retry memakai authorization code yang sudah dikonsumsi dan dapat menghasilkan `invalid_grant`. Kata "pasti" hanya berlaku pada kondisi tersebut, bukan pada setiap error transient. Lihat `src/infrastructure/auth/GoogleOAuthService.js:74-120` dan `src/utils/networkRetry.js:25-101`. |
| B3 | Valid dengan koreksi | `authMiddleware` memakai base Prisma client, tidak memilih `deletedAt`, dan tidak memeriksa nilai itu. User soft-delete yang masih memiliki access token akan tetap lolos sampai token kedaluwarsa. Namun `DeleteUser` sudah memanggil `invalidateAuthUserCache`, jadi bagian rekomendasi untuk menambahkan invalidasi cache tidak diperlukan pada jalur ini. Lihat `src/middleware/authMiddleware.js:70-99` dan `src/application/admin/commands/DeleteUser.js:11-19`. |
| B4 | Sebagian valid | Prisma migration diff menghasilkan `documents_current_version_id_id_fkey` dengan `ON DELETE RESTRICT` dan `document_versions_document_id_fkey` dengan `ON DELETE CASCADE`. Repository hanya memetakan `P2025`, sehingga pemanggilan repository langsung tidak memberi error domain yang tepat untuk `P2003`. Tetapi endpoint normal menolak penghapusan current version sebelum repository dipanggil, di `src/application/documents/DocumentVersionUseCases.js:19-33`. Cron juga mencatat error pada `src/cron/cleanupDeletedRecords.js:87-89`, bukan membuangnya tanpa log. Perilaku hard delete dokumen yang memiliki current version belum diuji terhadap database scratch. |
| B5 | Valid | `PrismaVersionRepository.create` membaca versi terakhir lalu membuat versi baru di luar transaksi atau retry. Upload paralel dapat bertabrakan pada unique constraint `[documentId, versionNumber]`. Lihat `src/repository/prisma/PrismaVersionRepository.js:19-65` dan `prisma/schema.prisma:227-229`. |
| C1 | Valid | Wipe hanya menimpa Buffer. Sebelum itu, kode membuat string `passphrase` yang tidak dapat dihapus secara deterministik oleh aplikasi Node.js. Jika caller memberikan Buffer sebagai password, fungsi juga menimpa Buffer milik caller. Klaim bahwa password langsung musnah dari RAM terlalu kuat. Lihat `src/infrastructure/pdf/PdfCryptographicSigner.js:16-33` dan `:58-63`. |
| C2 | Valid | Dokumen rencana tidak sinkron dengan implementasi: callback URL pada dokumen memakai `/api/v1`, route aktual dimount pada `/api/auth`; `VerificationToken` tidak berada di soft-delete extension dan tidak memiliki `deletedAt`; extension memang tidak mengintercept `findUnique`; method aktual bernama `getUserInfo`; dan `premiumUntil` masih ada di dokumentasi Swagger. Lihat `DATABASE_AND_OAUTH_EXECUTION_PLAN.md:246`, `src/app.js:188`, `src/infrastructure/prisma/softDeleteMiddleware.js:8-14`, `src/infrastructure/auth/GoogleOAuthService.js:128`, serta `src/docs/swagger/models.swagger.js:60-65`. |
| C3 | Valid pada tingkat implementasi | Field consent bersifat nullable. Jalur group menerima `consentText` dan timestamp dari input klien tanpa validasi wajib, sedangkan builder tanda tangan personal tidak meneruskan field consent. Temuan ini menunjukkan klaim consent belum ditegakkan end-to-end. Lihat `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js:26-47` dan `src/application/documents/DocumentSignatureUseCases.js:163-178`. Laporan ini tidak menilai kecukupan hukum dari mekanisme consent. |
| C4 | Valid, dampak terbatas | PostgreSQL secara default menaruh `NULL` di awal ketika mengurutkan `DESC`, sehingga draft dapat muncul sebelum signature yang memiliki `signedAt`. Query ini hanya dipakai sebagai fallback setelah `createMany`; client saat ini mendukung `createManyAndReturn`, sehingga dampaknya lebih sempit daripada yang tersirat dalam audit. Lihat `src/repository/prisma/PrismaSignatureRepository.js:95-114`. |
| C5 | Valid | `handleGoogleAuth` mencari email terlebih dahulu, baru mencari `googleId`. Jika email menunjuk ke user lain sementara Google ID sudah dipakai, update dapat gagal dengan `P2002` dan menghasilkan pesan generik. Lihat `src/repository/prisma/PrismaAuthRepository.js:764-804` dan `:856-861`. |

## Hasil perintah verifikasi

| Perintah | Hasil |
| --- | --- |
| `npx prisma validate` | Lulus. Prisma melaporkan schema valid. |
| `npm run lint` | Lulus dengan exit code 0. Script menjalankan `eslint . --quiet`. |
| `npm test -- --runInBand` | Gagal dengan exit code 1. Dua dari empat suite gagal, dengan dua test assertion gagal. |

Kegagalan test saat ini:

1. `__test__/utils/workerErrorMapper.test.js` mengharapkan pesan fallback yang berbeda dari implementasi saat ini.
2. `__test__/workers/signingOutcomeHandlers.test.js` gagal dimuat karena mock merujuk `src/services/groupCacheService.js`, tetapi file tersebut tidak ada.

Rencana eksekusi menyatakan seluruh 91 skenario pengujian lulus pada `DATABASE_AND_OAUTH_EXECUTION_PLAN.md:455-470`. Hasil `npm test` saat ini tidak mendukung klaim itu. Tiga belas script `scripts/test_t*.js` memang ada, tetapi tidak dijalankan dalam pemeriksaan ini karena beberapa script terhubung ke database lokal dan dapat menambah atau menghapus data uji.

## Rencana Implementasi Final

### Keputusan desain

- Token verifikasi disimpan menggunakan HMAC-SHA-256 dengan secret `VERIFICATION_TOKEN_PEPPER`, bukan SHA-256 polos. HMAC mencegah brute force offline terhadap OTP enam digit apabila database bocor.
- Aplikasi mencabut seluruh `VerificationToken` aktif saat deployment perubahan format token. Token lama tidak dicari dalam format plaintext sebagai fallback.
- OAuth memakai pola backend-for-frontend dengan cookie `HttpOnly` bila frontend dan backend dapat memakai konfigurasi cookie yang sama. Bila arsitektur frontend harus menerima token JSON, gunakan one-time exchange code berbasis Redis sebagai alternatif sementara.
- One-time exchange code bukan token sesi. Kode hanya merujuk data sesi yang disimpan server-side, berlaku 60 detik, dan hanya boleh dikonsumsi satu kali secara atomik.
- Nomor versi dokumen dibuat di dalam transaksi yang mengunci row `Document` terkait. Ini menyerialkan pembuatan versi untuk satu dokumen tanpa menghambat dokumen lain.
- Consent wajib diperiksa ketika signature berpindah ke status `SIGNED`. Waktu consent berasal dari server, bukan timestamp kiriman klien.

### Fase 0: Baseline dan test yang usang ✅ [x]

- [x] 1. Perbaiki import mock pada `__test__/workers/signingOutcomeHandlers.test.js` agar memakai `src/application/group-management/GroupCacheHelper.js`.
- [x] 2. Pertahankan pesan fallback generik di `src/errors/workerErrorMapper.js`. Sesuaikan assertion test yang mengharapkan `err.message` mentah, karena pesan mentah dapat membocorkan detail internal ke UI atau log.
- [x] 3. Jalankan `npm test -- --runInBand`. Hentikan implementasi bila baseline belum hijau.

Kriteria selesai: seluruh test baseline lulus tanpa mengubah perilaku keamanan mapper.

### Fase 1: Normalisasi email dan migrasi data ✅ [x]

- [x] 1. Buat helper tunggal, misalnya `normalizeEmail(email)`, yang melakukan validasi tipe, `trim()`, dan `toLowerCase()`.
- [x] 2. Terapkan helper pada semua boundary yang menerima atau menulis email: registrasi, login, forgot password, Google OAuth, serta create dan update user pada jalur admin.
- [x] 3. Tambahkan transformasi validator untuk request HTTP, tetapi pertahankan normalisasi di repository atau service sebagai pertahanan utama.
- [x] 4. Siapkan script migrasi sekali jalan yang hanya melakukan pemeriksaan awal terhadap collision email berbeda casing. Collision harus diselesaikan secara eksplisit sebelum proses lowercase dilakukan.
- [x] 5. Tambahkan test untuk registrasi, login, forgot password, Google linking, dan admin user dengan variasi casing email.

Kriteria selesai: satu email logis tidak dapat menghasilkan dua akun karena casing, dan data lama tidak diubah bila collision belum diselesaikan.

### Fase 2: Verification token dan anti-replay ✅ [x]

- [x] 1. Tambahkan `VERIFICATION_TOKEN_PEPPER` ke environment dan validasi keberadaannya ketika fitur token digunakan.
- [x] 2. Buat helper HMAC yang menghitung nilai dari tipe token dan token mentah. Memasukkan tipe mencegah token dari satu jenis dipakai pada flow lain.
- [x] 3. `createVerificationToken` mengirim token mentah ke pemanggil, tetapi hanya menyimpan HMAC di database. Objek hasil tidak boleh mengekspos nilai HMAC sebagai token yang akan dikirim ke pengguna.
- [x] 4. Refactor `verifyAndConsumeToken` agar menghitung HMAC dari input lalu menjalankan `updateMany` bersyarat atas token, tipe yang diharapkan, `isUsed: false`, dan `expiresAt` yang masih valid.
- [x] 5. Setelah `updateMany` menghasilkan tepat satu row, ambil record beserta user dan lakukan validasi akun. Jika hasilnya bukan satu, kembalikan error token generik tanpa membedakan token tidak ada, kadaluwarsa, atau telah dipakai.
- [x] 6. Hapus lookup plaintext pada `resetPassword` dan `verifyEmail`; kedua method harus bergantung pada hasil `verifyAndConsumeToken`.
- [x] 7. Saat deployment, tandai semua token aktif format lama sebagai `isUsed: true` dan informasikan bahwa link verifikasi atau reset lama harus dibuat ulang.

Kriteria selesai: token plaintext tidak tersimpan di tabel, hanya satu request paralel dapat mengonsumsi token, dan OTP tidak dapat diverifikasi dari database tanpa pepper aplikasi.

### Fase 3: Google OAuth dan transport token ✅ [x]

- [x] 1. Di `HandleGoogleCallback`, tolak profil dengan `isVerified !== true` memakai `AuthError.EmailNotVerified` sebelum memanggil repository.
- [x] 2. Ubah `handleGoogleAuth` menjadi lookup `googleId` terlebih dahulu. Jika tidak ditemukan, baru lookup email ter-normalisasi untuk account linking.
- [x] 3. Tangani collision secara eksplisit: bila Google ID dan email menunjuk ke dua user berbeda, tolak proses; bila email telah terikat Google ID berbeda, tolak proses; bila keduanya tidak ditemukan, buat user baru.
- [x] 4. Hapus retry dari `exchangeCodeForTokens`. Pertahankan retry pada `getUserInfo`, karena request tersebut idempoten.
- [x] 5. Pilihan utama: set access dan refresh token melalui cookie `HttpOnly`, `Secure`, `SameSite` yang sesuai arsitektur frontend, lalu redirect tanpa token maupun kode di URL.
- [x] 6. Alternatif exchange code diabaikan karena kontrak backend beralih penuh ke cookie sesi `HttpOnly` (`wesign_access` & `wesign_refresh`) sesuai keputusan `PHASE_3_IMPLEMENTATION_PLAN.md`.
- [x] 7. Pada redirect callback, tambahkan header `Cache-Control: no-store` dan `Referrer-Policy: no-referrer` serta sanitasi log dan URL dari bocoran token/state.
- [x] 8. Menggunakan cookie HttpOnly host-only tanpa state in-memory volatile.
- [x] 9. Persempit pengecualian CSRF: hapus `/api/auth/google` dari bypass CSRF dan gunakan exact path matching di `csrfMiddleware.js`.

Kriteria selesai: access token dan refresh token tidak pernah berada di URL, authorization code Google tidak di-retry, dan account linking selalu berpatokan pada identitas Google yang stabil.

### Fase 4: Soft delete, foreign key, dan concurrency versi ✅ [x]

- [x] 1. Tambahkan `deletedAt: true` pada select middleware autentikasi dan tolak user dengan `deletedAt` terisi.
- [x] 2. Audit semua jalur soft delete user. Setiap jalur wajib menginvalidasi cache profil user; `DeleteUser` saat ini sudah melakukannya.
- [x] 3. Map `P2003` di operasi repository yang memang dapat menghapus versi terikat menjadi `CommonError.Conflict`. Jangan memperkenalkan class error baru yang tidak digunakan proyek.
- [x] 4. Uji hard delete dokumen terhadap database scratch terlebih dahulu. Perubahan raw delete atau constraint hanya dilakukan bila test membuktikan kegagalan yang belum ditangani.
- [x] 5. Di `PrismaVersionRepository`, `PrismaPackageRepository`, dan `PrismaGroupDocumentWorkflowRepository`, pindahkan pembacaan versi terakhir dan insert versi baru ke transaksi yang mengunci row dokumen yang sama.
- [x] 6. Gunakan retry terbatas dengan backoff kecil hanya sebagai fallback untuk collision `document_version_number_unique`, bukan untuk semua `P2002` yang dapat berarti duplikasi hash atau constraint lain.

Kriteria selesai: token user soft-delete tidak lagi dapat memakai API, penghapusan relasi yang masih aktif menghasilkan konflik informatif, dan pembuatan versi paralel tidak menghasilkan nomor versi duplikat.

### Fase 5: Consent, RAM handling, dan dokumentasi ✅ [x]

- [x] 1. Validasi consent sebelum status personal, group, atau package signature menjadi `SIGNED`. Cakup `DocumentSignatureUseCases`, `GroupDocumentSignatureSigningUseCases`, `PackageSigningUseCases`, dan `PackageSigningJobUseCases`.
- [x] 2. Gunakan teks consent yang ditentukan server atau snapshot versi klausul yang jelas. Jangan memperlakukan teks bebas dari klien sebagai bukti otoritatif.
- [x] 3. Set `consentTimestamp` menggunakan `new Date()` di server pada saat transisi status. Jika waktu interaksi klien diperlukan, simpan dalam field terpisah dengan label yang jelas.
- [x] 4. Buat salinan password Buffer pada `PdfCryptographicSigner` sebelum wipe agar fungsi tidak memutasi Buffer caller. Dokumentasikan bahwa wipe hanya mengurangi paparan Buffer, bukan menghapus seluruh salinan string V8 secara deterministik.
- [x] 5. Hapus `premiumUntil` dari Swagger dan koreksi path OAuth pada `DATABASE_AND_OAUTH_EXECUTION_PLAN.md`.
- [x] 6. Perbaiki fallback urutan signature menjadi `signedAt DESC NULLS LAST`, lalu `id DESC` (disesuaikan karena `createdAt` tidak ada di skema `SignaturePersonal` dan `SignatureGroup`).

Kriteria selesai: consent tidak dapat kosong ketika signing selesai, timestamp bukti berasal dari server, dokumentasi sesuai implementasi, dan Buffer pemanggil tidak dihapus secara tidak sengaja.

### Fase 6: Pengujian dan verifikasi rilis [ ]

Tambahkan test sebelum tiap perbaikan dan pisahkan jenis test berikut:

- [ ] Unit test: normalisasi email, profil Google belum terverifikasi, collision identity Google, validasi soft delete, mapper error, dan redirect OAuth tanpa token URL.
- [ ] Integration test database: dua request paralel pada verification token, pembuatan versi paralel pada dokumen yang sama, serta foreign key hard delete pada database scratch.
- [ ] Integration test Redis: exchange code valid, telah dipakai, kadaluwarsa, nonce tidak cocok, dan kegagalan Redis.
- [ ] End-to-end browser: Google callback, cookie atau exchange flow, refresh sesi, logout, dan akses API setelah user soft-delete.

Jalankan gate berikut sebelum rilis:

```powershell
npm test -- --runInBand
npm run lint
npx prisma validate
```

Kriteria rilis: seluruh perintah lulus, test database scratch terdokumentasi, tidak ada token sesi pada URL atau log aplikasi, dan frontend sudah kompatibel dengan kontrak OAuth baru.

## Batas verifikasi

- Tidak ada pengujian OAuth ke Google atau browser end-to-end.
- Tidak ada pengujian hard delete pada database scratch karena pemeriksaan ini tidak boleh mengubah data database.
- Tidak ada evaluasi hukum terhadap UU ITE, UU PDP, atau PP 71/2019. Temuan compliance di atas hanya menilai apakah kode memenuhi klaim teknisnya sendiri.
