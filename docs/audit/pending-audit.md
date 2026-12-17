# Pending Audit - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Status | Backlog audit; belum ada temuan resmi |
| Tanggal disusun | 26 Oktober 2026 |
| Dasar | 9 laporan audit yang sudah selesai (Tahap 1-9) |
| Sifat | Dokumen perencanaan; bukan laporan temuan |
| Tujuan | Mendaftarkan modul yang belum diaudit, prioritas, ruang lingkup, dan rencana eksekusi |
| Cakupan | 12 route file; 7 sudah diaudit, 5 pending |
| Di luar cakupan | Frontend, akses produksi, uji penetrasi dinamis, uji beban, audit hukum PP 71/2019 dan UU PDP |

## 1. Ringkasan

Sembilan dokumen audit yang sudah ada menutup 7 dari 12 route file. Lima route file belum memiliki laporan audit khusus:

- `src/routes/adminRoutes.js`
- `src/routes/dashboardRoutes.js`
- `src/routes/historyRoutes.js`
- `src/routes/signatureAssetRoutes.js`
- `src/routes/signingJobRoutes.js`

Group dan Package masing-masing memakai dua dokumen, sehingga 9 dokumen hanya menutup 7 route file unik. Sisa lima modul ini belum boleh dianggap aman hanya karena sebagian kodenya disinggung di audit lain.

### 1.1 Dokumen yang sudah selesai

| No | Dokumen | Route utama | Status |
|---:|---|---|---|
| 1 | `Audit-Authentication.md` | `authRoutes` | Selesai |
| 2 | `Audit-UserProfile.md` | `userRoutes` | Selesai |
| 3 | `Audit-Document.md` | `documentRoutes` | Selesai |
| 4 | `Audit-GroupManagement.md` | `groupRoutes` (manajemen) | Selesai |
| 5 | `Audit-GroupDocument.md` | `groupRoutes` (dokumen) | Selesai |
| 6 | `Audit-GroupSignature.md` | `groupSignatureRoutes` | Selesai |
| 7 | `Audit-PackageDocument.md` | `packageRoutes` (dokumen) | Selesai |
| 8 | `Audit-PackageSignature.md` | `packageRoutes` (signing) | Selesai |
| 9 | `Audit-Signature.md` | `signatureRoutes` | Selesai |

### 1.2 Ringkasan pending audit

| ID | Modul | Route | Prioritas | Estimasi |
|---|---|---|---|---|
| PA-01 | Admin dan Moderasi | `adminRoutes` | P1 - tinggi | 1-2 hari |
| PA-02 | Signing Jobs | `signingJobRoutes` | P1 - tinggi | 1 hari |
| PA-03 | Signature Assets | `signatureAssetRoutes` | P2 - sedang | 1 hari |
| PA-04 | Dashboard | `dashboardRoutes` | P2 - sedang | 0,5 hari |
| PA-05 | History | `historyRoutes` | P2 - sedang | 0,5 hari |
| PA-06 | Cross-cutting dan Platform | Middleware global, config, worker, observability | P3 - opsional | 1-2 hari |

## 2. Matriks Cakupan Route

| Route | Status | Dokumen | Catatan |
|---|---|---|---|
| `authRoutes` | Selesai | `Audit-Authentication.md` | Termasuk rate limit, OAuth, cookie, CSRF |
| `userRoutes` | Selesai | `Audit-UserProfile.md` | Termasuk K-01 mass assignment |
| `documentRoutes` | Selesai | `Audit-Document.md` | Termasuk upload pipeline dan versi |
| `groupRoutes` | Selesai | `Audit-GroupManagement.md`, `Audit-GroupDocument.md` | Dua dokumen untuk dua domain |
| `groupSignatureRoutes` | Selesai | `Audit-GroupSignature.md` | Termasuk finalisasi dan draft |
| `packageRoutes` | Selesai | `Audit-PackageDocument.md`, `Audit-PackageSignature.md` | Dua dokumen untuk dua domain |
| `signatureRoutes` | Selesai | `Audit-Signature.md` | Personal signature dan verifikasi publik |
| `adminRoutes` | Pending | PA-01 | Hanya disinggung sebagai efek samping |
| `dashboardRoutes` | Pending | PA-04 | Query paket dibahas di audit Package, modul penuh belum |
| `historyRoutes` | Pending | PA-05 | Riwayat paket dibahas di audit Package, modul penuh belum |
| `signatureAssetRoutes` | Pending | PA-03 | Hanya disebut sepintas di Audit-UserProfile H-02 |
| `signingJobRoutes` | Pending | PA-02 | Worker sudah disinggung, API lifecycle belum |

## 3. Register Pending Audit

### PA-01 - Admin dan Moderasi

| Field | Nilai |
|---|---|
| Prioritas | P1 - tinggi |
| Status | Belum diaudit |
| Route | `src/routes/adminRoutes.js` (53 baris) |
| Controller | `src/controllers/adminController.js` (190 baris) |
| Use case | `src/application/admin/AdminUseCases.js` (90 baris) dan 14 file command/query (338 baris) |
| Repository | `src/repository/prisma/PrismaAdminRepository.js` (392 baris) |
| Validator | `src/validators/adminValidator.js` (72 baris) |
| Middleware | `src/middleware/adminMiddleware.js` (16 baris) |
| Schema | `User`, `UserReport`, `AuditLog`, `Document`, `Group` |
| Test | `__test__/unit/repository/PrismaAdminRepository.test.js` |
| Dependensi | `Audit-UserProfile.md` (H-01, M-03, M-04), `Audit-GroupManagement.md` (M-03), `Audit-Document.md` |

**Endpoint yang perlu diaudit:**

- `GET /api/admin/users`
- `POST /api/admin/users`
- `PATCH /api/admin/users/:userId`
- `DELETE /api/admin/users/:userId`
- `GET /api/admin/dashboard`
- `GET /api/admin/audit-logs`
- `GET /api/admin/documents`
- `DELETE /api/admin/documents/:documentId`
- `GET /api/admin/reports`
- `PATCH /api/admin/reports/:reportId`
- `GET /api/admin/trash`
- `POST /api/admin/trash/:documentId/restore`
- `DELETE /api/admin/trash/:documentId/permanent`

**Fokus audit:**

- Otorisasi `super_admin` di level route dan use case; pastikan tidak ada jalur yang melewati `adminMiddleware`.
- Perubahan role dan status user: siapa yang boleh, apakah ada proteksi terhadap penghapusan super admin terakhir, dan apakah perubahan langsung aktif lewat cache.
- Allowlist field pada create/update user; larangan unknown field; konsistensi dengan K-01 di `Audit-UserProfile.md`.
- Audit trail untuk create, update, delete, force delete, restore, permanent delete, dan perubahan status laporan.
- Validasi parameter dan body: `userId`, `documentId`, `reportId`, `reason`, `status`, `page`, `limit`, `search`.
- Pagination dan batas atas untuk daftar user, laporan, audit log, dokumen, dan trash.
- Konsistensi soft delete, hard delete, foreign key, cleanup storage, dan invalidasi cache.
- Data exposure pada audit log, laporan, dan statistik traffic.
- Test negatif untuk controller dan use case, bukan hanya repository.

**Indikasi awal yang perlu diverifikasi:**

| ID | Observasi | Bukti | Tindak lanjut |
|---|---|---|---|
| PA-OBS-01 | Daftar user tidak dipaginasi | `src/repository/prisma/PrismaAdminRepository.js:12-26` | Ukur jumlah user; tambah `page`/`limit` dan batas atas |
| PA-OBS-02 | Daftar laporan tidak dipaginasi dan memuat email pelapor | `src/repository/prisma/PrismaAdminRepository.js:307-316` | Tambah pagination dan batasi field |
| PA-OBS-03 | `limit` audit log tidak memiliki batas atas | `src/controllers/adminController.js:78-87` | Terapkan batas maksimum dan validasi angka |
| PA-OBS-04 | `updateUser` meneruskan `req.body` mentah | `src/controllers/adminController.js:42-46`; `src/application/admin/commands/UpdateUser.js:10-16` | Bandingkan dengan allowlist; uji field `userStatus`, `deletedAt`, `isVerified` |
| PA-OBS-05 | Validator update hanya memvalidasi field yang dikenal, tidak menolak unknown field | `src/validators/adminValidator.js:39-66` | Gunakan `matchedData` atau allowlist eksplisit |
| PA-OBS-06 | Force delete, restore, permanent delete, dan report ID tidak memakai validator | `src/routes/adminRoutes.js:36-50` | Tambah validator UUID dan panjang `reason` |
| PA-OBS-07 | Statistik traffic mengambil seluruh log 24 jam | `src/repository/prisma/PrismaAdminRepository.js:222-240` | Pertimbangkan agregasi di database atau batas waktu |
| PA-OBS-08 | Update user tidak masuk audit trail | `src/application/admin/commands/UpdateUser.js:5-21` | Cross-reference H-01 di `Audit-UserProfile.md` |
| PA-OBS-09 | Self-delete dicegah, tetapi belum ada bukti proteksi super admin terakhir | `src/application/admin/commands/DeleteUser.js:11-15` | Uji skenario dua super admin dan penghapusan beruntun |

**Definisi selesai:**

- Matriks otorisasi per endpoint terdokumentasi.
- Setiap input memiliki validator dan allowlist.
- Semua mutasi admin memiliki audit trail dengan data sebelumnya dan sesudahnya.
- Pagination dan batas atas terukur.
- Tidak ada temuan baru yang menduplikasi H-01, M-03, atau M-04 tanpa cross-reference.
- Minimal satu test negatif untuk controller/use case admin.

**Estimasi:** 1-2 hari; laporan 600-900 baris.

### PA-02 - Signing Jobs

| Field | Nilai |
|---|---|
| Prioritas | P1 - tinggi |
| Status | Belum diaudit |
| Route | `src/routes/signingJobRoutes.js` (51 baris) |
| Controller | `src/controllers/signingJobController.js` (69 baris) |
| Use case | `src/application/signing-jobs/` (4 file, 202 baris) |
| Repository | `src/repository/prisma/PrismaSigningJobRepository.js` (619 baris) |
| Worker | `src/workers/signingJobProcessor.js` (518 baris), `src/workers/signingOutcomeHandlers.js` (810 baris) |
| Middleware | `authMiddleware`, `validate` |
| Schema | `SigningJob` |
| Test | `PackageSigningJobUseCases.test.js` (tidak mencakup route/controller) |
| Dependensi | `Audit-Signature.md`, `Audit-PackageSignature.md`, `Audit-GroupSignature.md`, `Audit-GroupDocument.md` |

**Endpoint yang perlu diaudit:**

- `GET /api/signing-jobs/:jobId`
- `POST /api/signing-jobs/:jobId/retry`
- `POST /api/signing-jobs/:jobId/cancel`

**Fokus audit:**

- Matriks akses: pemilik job, `admin_group` untuk `group_finalize`, dan `super_admin`.
- IDOR dan enumerasi job UUID.
- Transisi status `queued`, `processing`, `failed`, `completed`, `cancelled`.
- Idempotensi retry/cancel dan race dengan worker.
- Perbedaan antara error yang `retryable` dan retry manual.
- Data yang diekspos: `errorCode`, `errorMessage`, `resultJson`, `progress`.
- Rate limit, audit log, dan CSRF untuk aksi retry/cancel.
- Integrasi dengan outcome handler dan cleanup signature.
- Test route/controller dan test negatif.

**Indikasi awal yang perlu diverifikasi:**

| ID | Observasi | Bukti | Tindak lanjut |
|---|---|---|---|
| PA-OBS-10 | Retry manual hanya memeriksa status `failed`, tidak memeriksa `errorCode` yang retryable | `src/application/signing-jobs/SigningJobCommandUseCases.js:12-31` | Putuskan apakah manual override memang diizinkan; jika tidak, gunakan `RETRYABLE_ERROR_CODES` |
| PA-OBS-11 | Retry dan cancel tidak memiliki rate limit | `src/routes/signingJobRoutes.js:1-51` | Tambah limiter per user/job |
| PA-OBS-12 | Retry dan cancel tidak menulis audit log | `src/application/signing-jobs/SigningJobCommandUseCases.js:12-52` | Tambah audit trail |
| PA-OBS-13 | `errorMessage` dan `resultJson` diteruskan ke response | `src/application/signing-jobs/SigningJobHelper.js:51-70` | Pastikan tidak memuat path internal, stack trace, atau data sensitif |
| PA-OBS-14 | `admin_group` dapat membaca status job grup | `src/application/signing-jobs/SigningJobHelper.js:18-34` | Verifikasi apakah scope admin grup cukup |
| PA-OBS-15 | Route sudah memvalidasi UUID, tetapi controller belum menguji format saat dipanggil langsung | `src/routes/signingJobRoutes.js:17-47` | Pertahankan validasi di route; tambah test kontrak |

**Definisi selesai:**

- Matriks akses per tipe job dan per peran terdokumentasi.
- Retry/cancel memiliki batas abuse dan audit trail.
- Data response tidak membocorkan detail internal.
- Race dengan worker diuji.
- Cross-reference ke audit worker yang sudah ada, tanpa mengulang root cause.

**Estimasi:** 1 hari; laporan 400-600 baris.

### PA-03 - Signature Assets

| Field | Nilai |
|---|---|
| Prioritas | P2 - sedang |
| Status | Belum diaudit |
| Route | `src/routes/signatureAssetRoutes.js` (24 baris) |
| Controller | `src/controllers/signatureAssetController.js` (78 baris) |
| Use case | `src/application/signature-assets/` (3 file, 274 baris) |
| Repository | `src/repository/prisma/PrismaSignatureAssetRepository.js` (122 baris) |
| Storage | Backblaze/S3 adapter dan cache signed URL |
| Schema | `SignatureAsset` |
| Test | Tidak ada test khusus |
| Dependensi | `Audit-UserProfile.md` H-02, `Audit-Document.md`, `Audit-GroupDocument.md` H-03 |

**Endpoint yang perlu diaudit:**

- `POST /api/signatures/assets`
- `GET /api/signatures/assets`
- `DELETE /api/signatures/assets/:id`
- `PATCH /api/signatures/assets/:id/default`

**Fokus audit:**

- Decode base64 dan validasi MIME; dukungan SVG perlu perlakuan khusus.
- Magic bytes, decompression bomb, ukuran buffer, dan batas body JSON.
- Rate limit dan kuota per tipe; race antara count dan create.
- Konsistensi default asset dan transaksi.
- Kepemilikan asset pada delete dan setDefault.
- Urutan hapus storage/database dan kegagalan sebagian.
- Signed URL, TTL, cache, dan akses publik.
- Validasi `type`, `label`, `isDefault`, `metadata`, dan `id`.
- Test untuk upload, quota, default, delete, dan input rusak.

**Indikasi awal yang perlu diverifikasi:**

| ID | Observasi | Bukti | Tindak lanjut |
|---|---|---|---|
| PA-OBS-16 | Batas input 5 MB, tetapi pesan error menyebut 2 MB | `src/application/signature-assets/SignatureAssetCommandUseCases.js:8`, `:136-141` | Samakan konstanta dan pesan; putuskan batas final |
| PA-OBS-17 | SVG diunggah mentah tanpa re-encode | `src/application/signature-assets/SignatureAssetCommandUseCases.js:154-156` | Verifikasi content-type dan header respons; pertimbangkan sanitasi atau larangan SVG |
| PA-OBS-18 | `metadata` di-`JSON.parse` tanpa try/catch | `src/controllers/signatureAssetController.js:30` | Tangani input rusak sebagai 400, bukan 500 |
| PA-OBS-19 | Kuota dihitung sebelum create tanpa transaksi | `src/application/signature-assets/SignatureAssetCommandUseCases.js:20`, `:101-107` | Uji request paralel; tambah constraint atau lock |
| PA-OBS-20 | Storage dihapus sebelum baris database | `src/application/signature-assets/SignatureAssetCommandUseCases.js:63-81` | Jika delete DB gagal, baris menunjuk file yang hilang |
| PA-OBS-21 | Route tidak memakai validator atau rate limit | `src/routes/signatureAssetRoutes.js:11-21` | Tambah validator UUID dan limiter upload |
| PA-OBS-22 | Tidak ada test khusus Signature Assets | `__test__` | Tambah test command/query dan route |
| PA-OBS-23 | Kontrol positif: kepemilikan dicek pada delete/setDefault dan raster dikompresi | `SignatureAssetCommandUseCases.js:63-66`, `:84-87`, `:158-162` | Pertahankan saat refactor |

**Definisi selesai:**

- Batas ukuran, MIME, dan magic bytes konsisten.
- SVG memiliki keputusan keamanan eksplisit.
- Kuota tidak dapat dilampaui lewat request paralel.
- Delete konsisten antara storage dan database.
- Ada test untuk input rusak dan akses lintas user.

**Estimasi:** 1 hari; laporan 400-600 baris.

### PA-04 - Dashboard

| Field | Nilai |
|---|---|
| Prioritas | P2 - sedang |
| Status | Belum diaudit |
| Route | `src/routes/dashboardRoutes.js` (19 baris) |
| Controller | `src/controllers/dashboardController.js` (45 baris) |
| Use case | `src/application/dashboard/` (2 file, 213 baris) |
| Repository | `src/repository/prisma/PrismaDashboardRepository.js` (236 baris) |
| Cache | Redis `dashboard:summary:<userId>`, TTL 60 detik |
| Test | Tidak ada test khusus |
| Dependensi | `Audit-PackageDocument.md`, `Audit-PackageSignature.md` (hanya query paket) |

**Endpoint yang perlu diaudit:**

- `GET /api/dashboard`

**Fokus audit:**

- Scoping `userId` pada semua query; pastikan tidak ada data user lain.
- Konsistensi hitungan `draft`, `pending`, `finalizing`, `completed`.
- Perlakuan dokumen soft-deleted, paket, dan grup.
- Batas query untuk signature, dokumen, dan paket.
- Penanganan error: `Promise.allSettled` dapat menyembunyikan kegagalan.
- Cache key, TTL, dan invalidasi setelah mutasi.
- Data exposure pada `ownerName`, `groupId`, dan aktivitas terbaru.
- Test untuk user tanpa data, data campuran, dan query gagal.

**Indikasi awal yang perlu diverifikasi:**

| ID | Observasi | Bukti | Tindak lanjut |
|---|---|---|---|
| PA-OBS-24 | Error query ditelan dan diganti nilai kosong | `src/application/dashboard/queries/GetDashboardSummary.js:23-41` | Pastikan kegagalan tidak menyesatkan UI; pertimbangkan partial flag |
| PA-OBS-25 | Helper invalidasi cache hanya dipanggil dari service legacy | `src/application/dashboard/DashboardUseCases.js:8-11`; `src/services/dashboardService.js` | Verifikasi wiring aktif; jika tidak, cache hanya mengandalkan TTL |
| PA-OBS-26 | Query signature grup memakai repository terpisah tanpa batas yang terlihat di use case | `GetDashboardSummary.js:50-60`; `PrismaDashboardRepository.js` | Audit limit di repository grup |
| PA-OBS-27 | Tidak ada test khusus Dashboard | `__test__` | Tambah test agregasi dan cache |

**Definisi selesai:**

- Semua query ter-scope ke user.
- Hitungan sesuai definisi status di schema.
- Kegagalan query memiliki perilaku yang jelas.
- Cache tidak menyajikan data basi melebihi TTL yang disepakati.
- Ada test agregasi dan cache.

**Estimasi:** 0,5 hari; laporan 300-450 baris.

### PA-05 - History

| Field | Nilai |
|---|---|
| Prioritas | P2 - sedang |
| Status | Belum diaudit |
| Route | `src/routes/historyRoutes.js` (20 baris) |
| Controller | `src/controllers/historyController.js` (60 baris) |
| Use case | `src/application/history/` (2 file, 104 baris) |
| Repository | `src/repository/prisma/PrismaHistoryRepository.js` (85 baris) |
| Cache | Redis `history:user:<userId>`, TTL 60 detik |
| Test | Tidak ada test khusus |
| Dependensi | `Audit-PackageDocument.md`, `Audit-PackageSignature.md` (riwayat paket) |

**Endpoint yang perlu diaudit:**

- `GET /api/history`

**Fokus audit:**

- Scoping `userId` pada signature personal, grup, dan paket.
- Pagination, batas maksimum, dan konsistensi metadata.
- Beban memori karena seluruh riwayat dimuat sebelum dipotong.
- Data pribadi: `ipAddress` dan judul dokumen.
- Cache key, TTL, dan invalidasi setelah signing.
- Penanganan `signedAt` null, duplikat, dan urutan waktu.
- Perbedaan bentuk response saat pagination aktif/tidak aktif.
- Test untuk user tanpa riwayat, banyak data, dan signature campuran.

**Indikasi awal yang perlu diverifikasi:**

| ID | Observasi | Bukti | Tindak lanjut |
|---|---|---|---|
| PA-OBS-28 | Seluruh riwayat dimuat ke memori sebelum dipotong | `src/application/history/queries/GetUserSigningHistory.js:15-30`, `:43-77` | Pertimbangkan pagination di database atau batas jumlah |
| PA-OBS-29 | `ipAddress` dikembalikan ke client | `GetUserSigningHistory.js:50-72` | Verifikasi kebutuhan; pertimbangkan hapus atau masking |
| PA-OBS-30 | Helper invalidasi cache hanya dipanggil dari service legacy | `src/application/history/HistoryUseCases.js:7-10`; `src/services/historyService.js` | Verifikasi wiring aktif |
| PA-OBS-31 | Bentuk response berubah tergantung query `page`/`limit` | `src/controllers/historyController.js:45-59` | Dokumentasikan kontrak dan uji kedua mode |
| PA-OBS-32 | Tidak ada test khusus History | `__test__` | Tambah test pagination dan scoping |

**Definisi selesai:**

- Semua sumber riwayat ter-scope ke user.
- Pagination konsisten dan tidak memuat seluruh tabel.
- Data pribadi memiliki justifikasi.
- Cache tidak menyajikan data basi melebihi TTL.
- Ada test untuk kedua bentuk response.

**Estimasi:** 0,5 hari; laporan 250-400 baris.

### PA-06 - Cross-cutting dan Platform (Opsional)

| Field | Nilai |
|---|---|
| Prioritas | P3 - opsional |
| Status | Belum diaudit sebagai satu laporan |
| Cakupan | Middleware global, config/deployment, worker queue, observability, database index/retensi |
| Dependensi | Semua audit modul; `Audit-Authentication.md` K-05 dan H-07 |

**Fokus audit:**

- Urutan middleware global di `src/app.js`: security header, CORS, body limit, CSRF, request fingerprint, traffic logger, error handler.
- Konsistensi rate limit dan key per user/IP.
- Konfigurasi produksi: cookie, proxy, trust proxy, secret, dan bucket.
- Worker queue: retry, dead letter, observability, idempotensi outcome.
- Logging: data sensitif, korelasi request, dan retensi.
- Schema: index untuk query panas, soft delete, dan foreign key.
- Backup/restore dan retensi data.
- Duplikasi temuan yang sudah ada harus dirujuk, bukan diulang.

**Definisi selesai:**

- Ada peta middleware dan urutannya.
- Gap config produksi terdokumentasi.
- Tidak ada duplikasi temuan modul.
- Rekomendasi operasional dapat ditindaklanjuti.

**Estimasi:** 1-2 hari; laporan 500-800 baris.

## 4. Rencana Eksekusi

| Tahap | Pending audit | Output | Alasan urutan |
|---|---|---|---|
| 10 | PA-01 Admin dan Moderasi | `Audit-Admin.md` | Privilege tertinggi dan permukaan paling berisiko |
| 11 | PA-02 Signing Jobs, PA-03 Signature Assets | `Audit-SigningJobsSignatureAssets.md` | Sama-sama menyentuh otorisasi job dan upload/storage |
| 12 | PA-04 Dashboard, PA-05 History | `Audit-DashboardHistory.md` | Modul baca yang lebih kecil; bisa digabung |
| 13 | PA-06 Cross-cutting | `Audit-Platform.md` | Laporan penutup; hanya jika dibutuhkan |

Alternatif jika ingin lebih cepat: gabungkan PA-02 sampai PA-05 dalam satu laporan `Audit-RemainingModules.md`. Namun laporan akan menjadi sangat panjang dan risiko analisis dangkal meningkat.

## 5. Kriteria Selesai Global

- Setiap endpoint memiliki matriks otorisasi dan kepemilikan.
- Setiap input memiliki validator, allowlist, dan batas panjang/ukuran.
- Setiap mutasi memiliki audit trail atau alasan eksplisit mengapa tidak.
- Setiap query daftar memiliki pagination dan batas atas.
- Setiap upload memiliki validasi isi file, batas ukuran, dan rate limit.
- Setiap temuan memiliki bukti `file:line`, dampak, perbaikan, dan langkah verifikasi.
- Temuan yang sama dengan audit sebelumnya dirujuk, bukan diduplikasi.
- Validasi akhir: ASCII-only, code fence seimbang, referensi `file:line` resolve, tabel konsisten.

## 6. Cross-reference yang Harus Dipakai

| Sumber | Relevansi |
|---|---|
| `Audit-UserProfile.md` K-01 | Pola mass assignment; bandingkan dengan `updateUser` admin |
| `Audit-UserProfile.md` H-01 | Audit trail perubahan role/status user |
| `Audit-UserProfile.md` H-02 | Validasi upload dan storage |
| `Audit-UserProfile.md` M-03 | Laporan user tanpa pagination/rate limit |
| `Audit-UserProfile.md` M-04 | Dampak penghapusan akun pada data terkait |
| `Audit-GroupManagement.md` M-03 | `DeleteUser` dan relasi grup |
| `Audit-GroupDocument.md` H-03 | Validasi upload dan magic bytes |
| `Audit-PackageDocument.md` | Query dashboard/history bagian paket |
| `Audit-PackageSignature.md` | Signing job paket dan worker |
| `Audit-GroupSignature.md` | Signing job grup dan finalisasi |
| `Audit-Signature.md` | Signing job personal dan worker |
| `Audit-Authentication.md` K-05, H-07 | Kredensial dan dependensi |

## 7. Batasan

- Dokumen ini adalah backlog, bukan laporan temuan. Semua observasi berstatus "perlu diverifikasi".
- Nomor baris mengacu pada working tree saat dokumen disusun, 26 Oktober 2026.
- Tidak ada akses ke database, Redis, Supabase, atau lingkungan produksi.
- Tidak ada uji dinamis, uji beban, atau uji penetrasi.
- Tidak ada source code yang diubah saat dokumen ini dibuat.

## 8. Checklist Status

- [x] 9 laporan audit selesai
- [x] Matriks 12 route file disusun
- [x] 5 modul pending diidentifikasi
- [x] PA-01 Admin dan Moderasi (`Audit-RemainingModules.md` & `531c391`)
- [x] PA-02 Signing Jobs (`Audit-RemainingModules.md` & `531c391`)
- [x] PA-03 Signature Assets (`Audit-RemainingModules.md` & `531c391`)
- [x] PA-04 Dashboard (`Audit-RemainingModules.md` & `531c391`)
- [x] PA-05 History (`Audit-RemainingModules.md` & `531c391`)
- [ ] PA-06 Cross-cutting dan Platform (opsional)
- [ ] Indeks audit `docs/audit/README.md`
