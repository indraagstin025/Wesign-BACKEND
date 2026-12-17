# Audit Keamanan Modul Pending (PA-01 s.d. PA-05) - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Ruang Lingkup | `adminRoutes`, `signingJobRoutes`, `signatureAssetRoutes`, `dashboardRoutes`, `historyRoutes` |
| Status | Diaudit & diperbaiki pada commit `531c391` dan Batch 4B |
| Referensi | [pending-audit.md](./pending-audit.md) |

---

## 1. Ringkasan Eksekutif & Matriks Otorisasi

| ID | Modul | Route Utama | Autentikasi | Kontrol Otorisasi | Status |
|---|---|---|---|---|---|
| PA-01 | Admin & Moderasi | `/api/admin/*` | `authMiddleware` | `adminMiddleware` (`super_admin`) + proteksi self-delete & super admin terakhir | Selesai |
| PA-02 | Signing Jobs | `/api/signing-jobs/*` | `authMiddleware` | Read: owner / `admin_group` / `super_admin`; Retry/Cancel: owner / `super_admin` | Selesai |
| PA-03 | Signature Assets | `/api/signatures/assets/*` | `authMiddleware` | Scoped strict by `asset.userId === req.user.id` | Selesai |
| PA-04 | Dashboard | `/api/dashboard` | `authMiddleware` | Scoped per `req.user.id` di seluruh query & Redis key | Selesai |
| PA-05 | History | `/api/history` | `authMiddleware` | Scoped per `signer_id = req.user.id` + filter `deleted_at IS NULL` | Selesai |

---

## 2. Daftar Temuan & Perbaikan Nyata

### PA-01 — Admin dan Moderasi
1. **Password Hash Terkekspos pada `createUser` (Tinggi):**
   - *Bukti sebelum:* `PrismaAdminRepository.createUser` tidak membatasi `select`, sehingga respons HTTP `201` mengandung hash `password`.
   - *Perbaikan:* Menambahkan explicit safe `select` (`id, email, name, isSuperAdmin, userStatus, createdAt`) di `src/repository/prisma/PrismaAdminRepository.js`, serta allowlist input di `src/application/admin/commands/CreateNewUser.js`.
2. **Mismatch Parameter `forceDeleteDocument` (Kritis Fungsional & Audit):**
   - *Bukti sebelum:* `adminController.js:118` mengirim `(adminId, documentId, reason, req)`, sedangkan `AdminUseCases.js:53` hanya menerima `(documentId, adminId, req)` dan membuang `req`.
   - *Perbaikan:* Menyelaraskan tanda tangan `forceDeleteDocument(adminId, documentId, reason, req)` di `src/application/admin/AdminUseCases.js`.
3. **Tanpa Paginasi User & Batas Atas Audit Log (Sedang):**
   - *Perbaikan:* Paginasi `findAllUsers({ page, limit, search })` dengan batas maks 100 di `PrismaAdminRepository.js`, `GetAllUsers.js`, dan `adminController.js`, serta cap `Math.min(100, ...)` di `PrismaAuditLogRepository.findAllLogs`.
4. **Penghapusan / Demosi Super Admin Terakhir (Tinggi):**
   - *Perbaikan:* Menambah `countActiveSuperAdmins(excludeUserId)` dan menolak `DeleteUser` / `UpdateUser` jika menghapus atau mencabut hak super admin aktif terakhir.
5. **Validator UUID/Query Admin, Audit Restore, & Cleanup Storage Permanent Delete (Sedang):**
   - *Perbaikan:* Validator UUID `documentId`, panjang `reason` (max 500), dan query paginasi pada `src/validators/adminValidator.js` & `src/routes/adminRoutes.js`; `RestoreDocument.js` melakukan cache invalidation & structured logging; `PermanentDeleteDocument.js` mencatat `HARD_DELETE_DOCUMENT` dan membersihkan file objek Backblaze B2 setelah record DB terhapus.

### PA-02 — Signing Jobs
1. **Manual Retry pada Error Permanen & Tanpa Rate Limiter (Sedang):**
   - *Perbaikan:* Menambah `signingJobMutationRateLimiter` (`15 req / 5 menit`) pada `POST /:jobId/retry` dan `POST /:jobId/cancel` di `src/routes/signingJobRoutes.js` & `src/middleware/rateLimitMiddleware.js`.
   - *Perbaikan:* `SigningJobCommandUseCases.retryJob` kini menolak `job.errorCode` yang tidak termasuk `RETRYABLE_ERROR_CODES`.
2. **Sanitasi `errorMessage` Eksternal (Rendah-Sedang):**
   - *Perbaikan:* Menambahkan `sanitizeJobErrorMessage` di `src/application/signing-jobs/SigningJobHelper.js` untuk memangkas path internal/whitespace berlebih maks 300 karakter.

### PA-03 — Signature Assets
1. **Potensi Stored XSS via Upload SVG & Spoofing MIME Raster (Tinggi):**
   - *Perbaikan:* Menambahkan `assertSafeSvgBuffer` di `src/application/signature-assets/SignatureAssetCommandUseCases.js` (menolak `<script>`, event handler `on*=`, URI `javascript:`/`vbscript:`/`data:text/html`, `<foreignObject>`, `<iframe>`, `<!ENTITY`, link eksternal) dan `checkMagicBytes` untuk PNG/JPEG.
2. **Inkonsistensi Batas 5MB vs 2MB, Error 500 JSON Malformed, & Tanpa Route Validator (Sedang):**
   - *Perbaikan:* Menyamakan `MAX_ASSET_INPUT_BYTES = 2 * 1024 * 1024` dengan pengecekan panjang base64 sebelum `Buffer.from`, membungkus `JSON.parse(metadata)` dalam `try/catch` (`400 BadRequest`) di `src/controllers/signatureAssetController.js`, serta memasang validator UUID/type/label & `signatureAssetUploadRateLimiter` di `src/routes/signatureAssetRoutes.js`.
3. **Race Condition Kuota 10 Aset & Urutan Delete Terbalik (Sedang):**
   - *Perbaikan:* Pengecekan kuota dipindah ke dalam transaksi `$transaction` dengan `SELECT ... FOR UPDATE` pada baris `users` di `PrismaSignatureAssetRepository.createWithDefault`; `deleteAsset` menghapus baris DB terlebih dahulu sebelum memanggil `fileStorage.deleteFile`.

### PA-04 (Dashboard) & PA-05 (History)
1. **Silent Failure pada Dashboard Aggregation (Rendah-Sedang):**
   - *Perbaikan:* `GetDashboardSummary.js` mencatat kegagalan via `logger.error`, menyertakan `partial: true` bila sebagian query gagal, dan fail-closed (`CommonError.DatabaseError`) jika seluruh subquery gagal.
2. **Validasi Query Paginasi History (Rendah):**
   - *Perbaikan:* `src/routes/historyRoutes.js` memvalidasi `page` (`>= 1`) dan `limit` (`1..200`); skalabilitas memori sudah ditangani di Milestone 3 Batch 3B (`PERF-05`).
