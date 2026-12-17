# System Design: Signing Features (Personal, Package, Group)

## Bagian 1 — Overview 3 Fitur

| Aspek | Personal | Package | Group |
|---|---|---|---|
| Use case utama (class + file) | `DocumentSignatureUseCases` (`src/application/documents/DocumentSignatureUseCases.js`) dibantu `DocumentSignatureJobUseCases` (`src/application/documents/DocumentSignatureJobUseCases.js`) | `PackageUseCases` (`src/application/packages/PackageUseCases.js`) didelegasikan ke `PackageSigningUseCases` (`src/application/packages/PackageSigningUseCases.js`) & `PackageSigningJobUseCases` (`src/application/packages/PackageSigningJobUseCases.js`) | `GroupDocumentSignatureUseCases` (`src/application/group-documents/GroupDocumentSignatureUseCases.js`) didelegasikan ke `GroupDocumentSignatureSigningUseCases` (`src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`) untuk penandatanganan, dan `GroupDocumentUseCases` (`src/application/group-documents/GroupDocumentUseCases.js`) didelegasikan ke `GroupDocumentFinalizationUseCases` (`src/application/group-documents/GroupDocumentFinalizationUseCases.js`) untuk finalisasi pembakaran |
| Route entry point | `POST /api/signatures/personal` (`src/routes/signatureRoutes.js:20`) | `POST /api/packages/:packageId/sign` (`src/routes/packageRoutes.js:88`) | **Sign:** `POST /api/group-signatures/:documentId/sign` (`src/routes/groupSignatureRoutes.js:64`)<br>**Finalize:** `POST /api/groups/:groupId/documents/:documentId/finalize` (`src/routes/groupRoutes.js:224`) & alias `POST /api/group-signatures` (`src/routes/groupSignatureRoutes.js:94`) |
| Siapa yang tanda tangan | Pemilik dokumen mandiri (`document.userId === userId`) | Pemilik paket dokumen (`package.userId === userId`), menandatangani seluruh dokumen dalam paket | Anggota grup yang ditugaskan sebagai signer pada dokumen (`GroupDocumentSigner`), divalidasi keanggotaannya via `GroupMember` |
| Berapa dokumen terlibat | 1 dokumen tunggal (`Document` + 1 versi aktif `DocumentVersion`) | Banyak dokumen (maksimal 5 dokumen via upload Multer, atau s/d 50 dokumen via direct/existing documents per `DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS`) | 1 dokumen grup tunggal (`Document` dengan atribut `groupId`) |
| Berapa signer | 1 signer (user pemilik dokumen) | 1 signer (user pemilik paket yang menandatangani seluruh dokumen) | Banyak signer (multiple signers) sesuai penugasan pada `group_document_signers` |
| Alur status | Dokumen: `pending`/`draft` → `completed`<br>Versi: `versionNumber` bertambah<br>Signature: `DRAFT` → `SIGNED` | Paket: `draft` → `completed` (atau `partial_failure` jika ada item gagal)<br>Setiap Dokumen di dalam paket: `draft`/`pending` → `completed` | Dokumen: `draft` → `pending` (saat workflow signer aktif) → `finalizing` (saat job worker berjalan) → `completed`<br>Signer: `PENDING` → `SIGNED` (atau `REJECTED`)<br>Signature: `DRAFT` → `SIGNED` |
| Mode: sync / job / dual | **Dual** (Sync via `_executePersonalSigningSync` jika `SIGNING_JOB_ENABLED=false`; Job via `enqueuePersonalSigningJob` jika `SIGNING_JOB_ENABLED=true` atau `signingMode=job`) | **Dual** (Sync via `_executePackageSigningSync` jika `SIGNING_JOB_ENABLED=false`; Job via `enqueuePackageSigningJob` jika `SIGNING_JOB_ENABLED=true` atau `signingMode=job`) | **Split**: Penandatanganan individual signer (`signDocument`) murni **Sync** (database row write); Finalisasi pembakaran PDF (`finalizeGroupDocument`) murni **Job-Only** (queue-only via `SigningJob`) |
| Idempotency: ada / tidak | **Ada** (`requireIdempotencyKey` middleware, deduplikasi hash via `resolveExistingPersonalSigningJob`, shortcut `_buildAlreadyCompletedPersonalResponse`, dan reuse version di `SigningOutcomeHandlers._handlePersonal`) | **Ada** (`requireIdempotencyKey` middleware, lookup existing job via `resolveExistingPackageSigningJob`, shortcut `buildAlreadyCompletedPackageResponse`, dan idempotent skip per item di `SigningOutcomeHandlers._handlePackage`) | **Ada** (Tahap sign: idempotent retry check via `_resolvePendingGroupSignerOrRetry` mengembalikan `alreadySignedResponse`; Tahap finalize: `requireIdempotencyKey` middleware, shortcut `_buildAlreadyCompletedResponse`, dan constraint unik DB `[userId, idempotencyKey]`) |
| Trigger finalisasi | Dipicu langsung oleh penandatangan saat submit data tanda tangan personal | Dipicu langsung oleh pemilik paket saat submit data tanda tangan paket | Dipicu secara terpisah oleh **Admin Grup** atau **Pengunggah Dokumen** setelah semua signer menyelesaikan tanda tangan (`pendingCount === 0` dan `rejectedCount === 0`) |

---

## Bagian 2 — Dependency Matrix

| Komponen | Personal? | Package? | Group? | Catatan |
|---|---|---|---|---|
| `SigningJobUseCases` | Ya | Ya | Ya | Di-inject ke `DocumentSignatureUseCases` (`container.js:139`), `PackageUseCases` (`container.js:197`), dan `GroupDocumentUseCases` (`container.js:176`). Menangani pendaftaran job ke tabel `signing_jobs` untuk eksekusi background worker. |
| `PdfService` | Ya | Ya | Ya | Di-inject ke `DocumentSignatureUseCases` (`container.js:135`), `PackageUseCases` (`container.js:193`), dan `GroupDocumentUseCases` (`container.js:173`). Digunakan langsung pada sync mode (Personal & Package) dan di-instansiasi dalam worker pool thread untuk pembakaran visual signature, QR code, serta digital certificate. |
| `AuditService` | Ya | Ya | Ya | Di-inject ke `DocumentSignatureUseCases` (`container.js:136`), `PackageUseCases` (`container.js:194`), dan `GroupDocumentSignatureUseCases` (`container.js:149`). Mencatat audit log kepatuhan hukum (`SIGN_DOCUMENT_PERSONAL`, `SIGN_PACKAGE`, `SIGN_DOCUMENT_GROUP`). |
| `AuditTrailUploader` | Ya | Ya | Ya* | Di-inject ke `DocumentSignatureUseCases` (`container.js:140`). Pada Package di-instansiasi di `PackageSigningUseCases:298`. Pada Group digunakan saat pembakaran PDF final oleh worker/service. Mengunggah PDF audit trail ke object storage Backblaze B2. |
| `BackblazeFileStorage` | Ya | Ya | Ya | Di-inject sebagai `fileStorage` ke `DocumentSignatureUseCases` (`container.js:138`), `PackageUseCases` (`container.js:196`), dan `GroupDocumentUseCases` (`container.js:171`). Bertanggung jawab atas penyimpanan fisik file PDF dan presigned URL. |
| `Hasher` | Ya | Ya | Ya | Digunakan di `DocumentSignatureUseCases` (`DocumentSignatureUseCases.js:33, 62`), `PackageUseCases` (`PackageUseCases.js:57`), dan `GroupDocumentUseCases` (`GroupDocumentUseCases.js:62`). Menghasilkan digest SHA-256 hex untuk verifikasi integritas file. |
| `DocumentAccessGuard` | Tidak | Ya | Ya | Di-instansiasi di `PackageUploadUseCases:84` (untuk verifikasi hak dokumen saat create package) dan `GroupDocumentUseCases:59` (untuk verifikasi hak dokumen grup). Pada Personal tidak digunakan karena validasi kepemilikan dicek langsung via `isSameId(document.userId, userId)`. |
| `DocumentRepository` | Ya | Ya | Ya | `PrismaDocumentRepository` di-inject ke `DocumentSignatureUseCases` (`container.js:133`), `PackageUseCases` (`container.js:191`), `GroupDocumentSignatureUseCases` (`container.js:146`), dan `GroupDocumentUseCases` (`container.js:166`). Mengelola query dan mutasi status tabel `documents`. |
| `VersionRepository` | Ya | Ya | Ya | `PrismaVersionRepository` di-inject ke `DocumentSignatureUseCases` (`container.js:134`), `PackageUseCases` (`container.js:192`), `GroupDocumentSignatureUseCases` (`container.js:147`), dan `GroupDocumentUseCases` (`container.js:167`). Mengelola versi PDF pada tabel `document_versions`. |
| `PackageRepository` | Tidak | Ya | Tidak | `PrismaPackageRepository` hanya di-inject ke `PackageUseCases` (`container.js:190`) untuk mengelola entitas `signing_packages`, `package_documents`, dan `package_signatures`. (Hanya diakses read-only pada `VerificationUseCases:126` untuk verifikasi publik). |
| `GroupSignerRepository` (`PrismaGroupDocumentSignerRepository`) | Tidak | Tidak | Ya | Di-inject ke `GroupDocumentSignatureUseCases` (`container.js:145`) dan `GroupDocumentUseCases` (`container.js:169`). Mengelola data antrean penanda tangan pada tabel `group_document_signers`. |
| `SignatureRepository` (`PrismaSignatureRepository`) | Ya | Tidak | Tidak | Di-inject ke `DocumentSignatureUseCases` (`container.js:132`). Mengelola persistensi tanda tangan pribadi pada tabel `signatures_personal`. |
| `GroupSignatureRepository` (`PrismaGroupSignatureRepository`) | Tidak | Tidak | Ya | Di-inject ke `GroupDocumentSignatureUseCases` (`container.js:144`) dan `GroupDocumentUseCases` (`container.js:170`). Mengelola tanda tangan grup pada tabel `signatures_group`. |
| `GroupMemberRepository` (`PrismaGroupMemberRepository`) | Tidak | Tidak | Ya | Di-inject ke `GroupDocumentSignatureUseCases` (`container.js:148`) dan `GroupDocumentUseCases` (`container.js:168`). Memverifikasi keanggotaan dan role admin grup. |
| `GroupDocumentWorkflowRepository` | Tidak | Tidak | Ya | Di-inject ke `GroupDocumentUseCases` (`container.js:177`) dan worker outcome handler (`signingOutcomeHandlers.js:54, 336`) untuk eksekusi atomik finalisasi grup di database. |
| `NotificationService` (`WhatsAppNotificationService`) | Tidak | Tidak | Ya | Di-inject ke `GroupDocumentSignatureUseCases` (`container.js:151`) dan `GroupDocumentUseCases` (`container.js:174`). Mengirim notifikasi WhatsApp ke Admin saat dokumen siap difinalisasi. |
| `RealtimeEmitter` / `Socket.io` (`io`) | Tidak | Tidak | Ya | Di-inject ke `GroupDocumentSignatureUseCases` (`container.js:150`) dan `GroupDocumentUseCases` (`container.js:175`). Mem-broadcast event `group_document_update` ke room grup saat draft dibuat/diubah/ditandatangani. |

---

## Bagian 3 — Shared Layer Analysis

Berikut adalah berkas-berkas bersama yang dipakai oleh lebih dari satu fitur penandatanganan:

- FILE: `src/infrastructure/pdf/PdfService.js`
  - CLASS: `PDFService`
  - TANGGUNG JAWAB: Mengorkestrasi pembakaran visual tanda tangan, kode QR verifikasi, stempel waktu, sertifikat digital P12, dan lampiran audit trail ke dalam buffer dokumen PDF.
  - DIPAKAI OLEH: Personal Signing, Package Signing, Group Signing (via worker thread pool).
  - METHOD YANG DIPANGGIL: `generateSignedPdf(documentVersionId, signaturesToEmbed, options)`.
  - RISIKO JIKA DIUBAH: Perubahan pada kalkulasi koordinat, pembacaan P12 certificate, atau format return `{ signedFileBuffer, publicUrl, accessCode, auditTrailBuffer }` akan merusak output PDF di Personal Signing, Package Signing, serta worker background job Group Finalize.

- FILE: `src/infrastructure/pdf/AuditTrailUploader.js`
  - CLASS: `AuditTrailUploader`
  - TANGGUNG JAWAB: Mengunggah buffer dokumen audit trail independen ke cloud object storage (Backblaze B2) dengan penamaan path yang terstandarisasi dan deterministik.
  - DIPAKAI OLEH: Personal Signing, Package Signing, Group Signing (via worker outcome).
  - METHOD YANG DIPANGGIL: `upload(userId, buffer, { storageKey })`.
  - RISIKO JIKA DIUBAH: Jika path format berubah atau upload melempar unhandled error, proses post-PDF pada Personal dan Package Signing sync akan gagal dan memicu rollback versi dokumen.

- FILE: `src/infrastructure/hashing/Hasher.js`
  - CLASS: `Hasher`
  - TANGGUNG JAWAB: Menyediakan fungsi utilitas kriptografis untuk menghasilkan checksum hash SHA-256 dalam representasi heksadesimal.
  - DIPAKAI OLEH: Personal Signing, Package Signing, Group Signing.
  - METHOD YANG DIPANGGIL: `sha256Hex(buffer)`.
  - RISIKO JIKA DIUBAH: Nilai `signedFileHash` yang disimpan di database akan korup atau tidak cocok dengan checksum fisik file PDF, menggagalkan fitur verifikasi integritas file publik (UU ITE).

- FILE: `src/infrastructure/audit/AuditService.js`
  - CLASS: `AuditService`
  - TANGGUNG JAWAB: Mencatat rekam jejak aktivitas penandatanganan secara terpusat ke dalam tabel database `audit_logs` untuk audit trail hukum.
  - DIPAKAI OLEH: Personal Signing, Package Signing, Group Signing.
  - METHOD YANG DIPANGGIL: `log(action, actorId, targetId, description, req)`.
  - RISIKO JIKA DIUBAH: Format action audit atau kegagalan penyimpanan log dapat mengganggu keabsahan bukti forensik digital ketiga fitur penandatanganan.

- FILE: `src/repository/backblaze/BackblazeFileStorage.js`
  - CLASS: `BackblazeFileStorage`
  - TANGGUNG JAWAB: Mengelola integrasi API cloud storage Backblaze B2 untuk penyimpanan buffer file PDF, download stream, dan pembuatan presigned URL.
  - DIPAKAI OLEH: Personal Signing, Package Signing, Group Signing.
  - METHOD YANG DIPANGGIL: `uploadFile(path, buffer, mimeType)`, `deleteFile(path)`, `getFileStream(path)`.
  - RISIKO JIKA DIUBAH: File PDF bertanda tangan tidak dapat disimpan atau diunduh, menyebabkan kegagalan menyeluruh pada seluruh transaksi penandatanganan di Personal, Package, maupun Group.

- FILE: `src/domain/DocumentAccessGuard.js`
  - CLASS: `DocumentAccessGuard`
  - TANGGUNG JAWAB: Memeriksa dan memvalidasi hak akses otorisasi user terhadap suatu dokumen berdasarkan kepemilikan pribadi, keanggotaan paket, penugasan signer grup, atau role admin grup.
  - DIPAKAI OLEH: Package Signing (`PackageUploadUseCases.verifyAccess`), Group Signing (`GroupDocumentUseCases.accessGuard`).
  - METHOD YANG DIPANGGIL: `verifyAccess(document, userId, errorMessage)`, `verifyOwnership(document, userId, errorMessage)`.
  - RISIKO JIKA DIUBAH: Celah keamanan pembobolan akses dokumen (IDOR) atau sebaliknya false-positive blocking yang menolak penanda tangan sah dalam paket atau grup.

- FILE: `src/repository/prisma/PrismaDocumentRepository.js`
  - CLASS: `PrismaDocumentRepository`
  - TANGGUNG JAWAB: Melakukan abstraksi operasi persistensi data dokumen pada tabel database PostgreSQL `documents`.
  - DIPAKAI OLEH: Personal Signing, Package Signing, Group Signing.
  - METHOD YANG DIPANGGIL: `findByIdSimple(id)`, `findById(id, userId)`, `findGroupDocumentById(documentId, groupId, options)`, `update(id, data, options)`, `withTransaction(fn)`.
  - RISIKO JIKA DIUBAH: Status dokumen gagal diperbarui ke `completed` atau transaksi rollback atomik gagal, meninggalkan inkonsistensi status dokumen antar ketiga fitur.

- FILE: `src/repository/prisma/PrismaVersionRepository.js`
  - CLASS: `PrismaVersionRepository`
  - TANGGUNG JAWAB: Mengelola data versi dokumen bertingkat (`document_versions`), pencatatan hash file, URL storage, dan pengecekan batas revisi.
  - DIPAKAI OLEH: Personal Signing, Package Signing, Group Signing.
  - METHOD YANG DIPANGGIL: `findById(id)`, `findMetadataById(id)`, `countByDocumentId(documentId)`, `create(data, options)`, `findBySignedFileHash(hash)`.
  - RISIKO JIKA DIUBAH: Versi baru hasil penandatanganan gagal terbuat, urutan versi rusak, atau pengecekan batas maksimal versi gagal pada Personal, Package, dan Group.

- FILE: `src/application/signing-jobs/SigningJobUseCases.js`
  - CLASS: `SigningJobUseCases`
  - TANGGUNG JAWAB: Mengelola pembuatan antrean pekerjaan penandatanganan di latar belakang dan penyelesaian status pekerjaan berbasis job worker.
  - DIPAKAI OLEH: Personal Signing (`DocumentSignatureJobUseCases`), Package Signing (`PackageSigningJobUseCases`), Group Signing (`GroupDocumentFinalizationUseCases`).
  - METHOD YANG DIPANGGIL: `enqueueJob(data)`, `findByIdempotencyKey(userId, key)`, `getJobById(jobId, userId)`.
  - RISIKO JIKA DIUBAH: Seluruh alur kerja penandatanganan mode asinkron (background queue) pada Personal, Package, dan Group Finalize akan gagal mendaftarkan atau memantau antrean tugas.

- FILE: `src/workers/signingOutcomeHandlers.js`
  - CLASS: `SigningOutcomeHandlers`
  - TANGGUNG JAWAB: Menerapkan perubahan data transaksional ke database (side-effects) setelah thread pool pekerja PDF menyelesaikan penandatanganan dokumen di latar belakang.
  - DIPAKAI OLEH: Personal Signing (`_handlePersonal`), Group Signing (`_handleGroupFinalize`), Package Signing (`_handlePackage`).
  - METHOD YANG DIPANGGIL: `handle(job, workerResult, extras)`.
  - RISIKO JIKA DIUBAH: Dokumen yang selesai ditandatangani oleh worker di latar belakang tidak akan pernah ter-update statusnya ke `completed` di database, atau kode akses dokumen hilang pada ketiga fitur.

- FILE: `src/middleware/requireIdempotencyKey.js`
  - CLASS: `requireIdempotencyKey` (Express Middleware Function)
  - TANGGUNG JAWAB: Memvalidasi keberadaan header `Idempotency-Key` atau `X-Idempotency-Key` untuk mencegah eksekusi ganda pada operasi mutasi finansial/dokumen penting.
  - DIPAKAI OLEH: Personal Signing (`POST /api/signatures/personal`), Package Signing (`POST /api/packages/:packageId/sign`), Group Finalize (`POST /api/groups/:groupId/documents/:documentId/finalize` & `POST /api/group-signatures`).
  - METHOD YANG DIPANGGIL: Middleware invocation `(req, res, next)`.
  - RISIKO JIKA DIUBAH: Kehilangan proteksi penyerahan ganda (double-submission) atau penolakan keliru terhadap request sah pada endpoint penandatanganan ketiga fitur.

- FILE: `src/utils/urlHelper.js`
  - CLASS: `urlHelper` (Utility Functions)
  - TANGGUNG JAWAB: Membangun URL verifikasi publik yang disematkan ke dalam QR Code tanda tangan fisik pada dokumen PDF.
  - DIPAKAI OLEH: Personal Signing, Package Signing, Group Signing.
  - METHOD YANG DIPANGGIL: `buildVerificationUrl(signatureId)`.
  - RISIKO JIKA DIUBAH: QR code pada dokumen hasil tanda tangan akan mengarah ke domain atau format URL yang salah, merusak proses verifikasi keaslian dokumen oleh pihak ketiga.

- FILE: `src/domain/SignatureValidator.js`
  - CLASS: `SignatureValidator` (Validation Function)
  - TANGGUNG JAWAB: Memvalidasi keabsahan format gambar tanda tangan (Base64 PNG/JPEG atau HTTPS URL terpercaya).
  - DIPAKAI OLEH: Personal Signing (`DocumentSignatureUseCases._validateSignatureImageUrl`), Group Signing (`GroupDocumentSignatureUseCases.context._validateSignatureImageUrl`).
  - METHOD YANG DIPANGGIL: `validateSignatureImageUrl(url, options)`.
  - RISIKO JIKA DIUBAH: Payload gambar tanda tangan yang rusak/berbahaya lolos validasi, atau sebaliknya format gambar tanda tangan yang sah ditolak sistem pada Personal dan Group Signing.

---

## Bagian 4 — Request Lifecycle

### 1. Personal Signing Lifecycle

#### A. Synchronous Flow (`wantsJob = false`)
```text
Client
  │  POST /api/signatures/personal
  ▼
[src/routes/signatureRoutes.js] (router.post)
  │  authMiddleware, requireIdempotencyKey
  ▼
[src/middleware/authMiddleware.js] (authMiddleware)
  │  Validasi Bearer JWT Token -> req.user
  ▼
[src/middleware/requireIdempotencyKey.js] (requireIdempotencyKey)
  │  Validasi Header Idempotency-Key -> req.idempotencyKey
  ▼
[src/controllers/signatureController.js] (addPersonalSignature)
  │  Ekstraksi payload signatures, displayQrCode, auditTrailMode, auditData
  ▼
[src/application/documents/DocumentSignatureUseCases.js] (addPersonalSignature)
  │  1. _validatePersonalSignatureImages -> SignatureValidator.validateSignatureImageUrl
  │  2. _loadPersonalSigningContext -> userService.findById, versionRepository.findById, verify isSameId(document.userId, userId)
  │  3. _assertPersonalVersionLimit -> versionRepository.countByDocumentId < 20
  │  4. signatureRepository.createMany -> Insert baris tabel signatures_personal
  │  5. _buildPersonalSignaturesForPdf -> mapping koordinat tanda tangan
  │  6. _executePersonalSigningSync
  ▼
[src/infrastructure/pdf/PdfService.js] (generateSignedPdf)
  │  Embedding visual tanda tangan, QR Code verifikasi, dan apply Digital Certificate P12
  ▼
[src/infrastructure/pdf/AuditTrailUploader.js] (upload)
  │  BackblazeFileStorage.uploadFile -> simpan audit trail PDF ke B2
  ▼
[src/application/documents/DocumentSignatureUseCases.js] (_persistSignedVersionAtomically)
  │  documentRepository.withTransaction
  │    ├── versionRepository.create (Insert versi baru ke document_versions)
  │    └── documentRepository.update (Update status="completed", signedFileUrl, currentVersionId)
  ▼
[src/infrastructure/audit/AuditService.js] (log)
  │  PrismaAuditLogRepository -> Catat action SIGN_PERSONAL ke audit_logs
  ▼
[src/lib/cache.js] (invalidatePattern)
  │  Hapus Redis cache key list dokumen: docs:list:<userId>:*
  ▼
[src/controllers/signatureController.js] (sendSuccess)
  │  HTTP 200 OK: { versionId, url, accessCode, auditTrailUrl, mode: "sync" }
  ▼
Client
```

#### B. Asynchronous / Job Flow (`wantsJob = true`)
```text
Client
  │  POST /api/signatures/personal
  ▼
[src/routes/signatureRoutes.js] -> [src/controllers/signatureController.js]
  ▼
[src/application/documents/DocumentSignatureUseCases.js] (addPersonalSignature)
  │  Idempotent check: jobUseCases.resolveExistingPersonalSigningJob
  │  signatureRepository.createMany -> Insert row signatures_personal
  │  jobUseCases.enqueuePersonalSigningJob
  ▼
[src/application/signing-jobs/SigningJobUseCases.js] (enqueueJob)
  │  PrismaSigningJobRepository.create -> Insert baris status="queued" ke signing_jobs
  ▼
[src/controllers/signatureController.js]
  │  HTTP 202 Accepted: { jobId, status: "queued", mode: "job" }
  ▼
Client

[BACKGROUND WORKER LIFECYCLE]
[src/workers/signingJobRunner.js] -> Klaim job dari signing_jobs via claimNextJob
  ▼
[src/workers/signingJobProcessor.js] (process)
  │  Heartbeat & progress update (30%)
  │  pdfSigningThreadPool.run(payload) -> thread pekerja membakar PDF & upload ke B2
  ▼
[src/workers/signingOutcomeHandlers.js] (_handlePersonal)
  │  1. Idempotent guard check (versionId / completed state / signedFileHash)
  │  2. versionRepository.create (DocumentVersion baru)
  │  3. signatureRepository.update (Update accessCode pada first signature)
  │  4. documentRepository.update (status="completed", signedFileUrl, currentVersionId)
  │  5. auditService.log ("SIGN_DOCUMENT_PERSONAL")
  │  6. invalidateAffectedCaches (docs:list:<userId>:*)
  ▼
[src/repository/prisma/PrismaSigningJobRepository.js] (markCompleted)
  │  Update status="completed", resultJson, progress=100 pada signing_jobs
```

---

### 2. Package Signing Lifecycle

#### A. Synchronous Flow (`wantsJob = false`)
```text
Client
  │  POST /api/packages/:packageId/sign
  ▼
[src/routes/packageRoutes.js] (router.post)
  │  authMiddleware, requireIdempotencyKey
  ▼
[src/controllers/packageController.js] (signPackage)
  │  Ekstraksi packageId, signatures payload, userIpAddress, auditTrailMode
  ▼
[src/application/packages/PackageUseCases.js] (signPackage)
  ▼
[src/application/packages/PackageSigningUseCases.js] (signPackage)
  │  1. _getPackageDetails -> packageRepository.findByIdWithFullDetails
  │  2. Check status paket: jika "completed" return buildAlreadyCompletedPackageResponse
  │  3. _executePackageSigningSync
  │     Looping setiap dokumen dalam paket (pkg.documents):
  │       a. Check version limit: versionRepository.countByDocumentId < 20
  │       b. _signSinglePackageItem:
  │          - createPackageSignaturesOrThrow -> packageRepository.createPackageSignatures (insert package_signatures)
  │          - pdfService.generateSignedPdf -> bakar visual & sertifikat PDF item
  │          - packageRepository.updateSignature -> simpan accessCode
  │          - AuditTrailUploader.upload -> upload audit trail PDF item ke B2
  │          - packageRepository.finalizePackageItemDb:
  │              Prisma Transaction:
  │                * versionRepository.create (buat DocumentVersion baru)
  │                * documentRepository.update (status="completed", signedFileUrl)
  │                * packageDocument update
  │  4. packageRepository.updatePackageStatus -> status="completed" (atau "partial_failure")
  │  5. auditService.log -> action="SIGN_PACKAGE"
  │  6. Invalidate cache list paket & list dokumen user
  ▼
[src/controllers/packageController.js] (sendSuccess)
  │  HTTP 200 OK: { packageId, status, success: [...], failed: [...], mode: "sync" }
  ▼
Client
```

#### B. Asynchronous / Job Flow (`wantsJob = true`)
```text
Client
  │  POST /api/packages/:packageId/sign
  ▼
[src/routes/packageRoutes.js] -> [src/controllers/packageController.js]
  ▼
[src/application/packages/PackageUseCases.js] -> [src/application/packages/PackageSigningUseCases.js]
  │  Idempotent lookup: signingJobUseCases.resolveExistingPackageSigningJob
  │  signingJobUseCases.enqueuePackageSigningJob:
  │    - Looping dokumen paket, pre-create baris tanda tangan via createPackageSignaturesOrThrow
  │    - Susun items payload
  │    - signingJobService.enqueueJob (type: "package")
  ▼
[src/controllers/packageController.js]
  │  HTTP 202 Accepted: { jobId, status: "queued", mode: "job" }
  ▼
Client

[BACKGROUND WORKER LIFECYCLE]
[src/workers/signingJobRunner.js] -> Klaim job type="package"
  ▼
[src/workers/signingJobProcessor.js] (process)
  ▼
[src/workers/signingOutcomeHandlers.js] (_handlePackage)
  │  Loop sequential dokumen di payload.items:
  │    1. Idempotent check (_skipCompletedPackageItemIfNeeded)
  │    2. runWorker(itemPayload) -> worker thread membakar PDF dokumen ke B2
  │    3. packageRepository.finalizePackageItemDb (create DocumentVersion & update Document completed)
  │    4. packageRepository.updateSignature (simpan accessCode)
  │  packageRepository.updatePackageStatus ("completed" atau "partial_failure")
  │  auditService.log ("SIGN_PACKAGE")
  │  invalidateAffectedCaches (pkgs:list & docs:list)
  ▼
[src/repository/prisma/PrismaSigningJobRepository.js] (markCompleted)
```

---

### 3. Group Signing Lifecycle

Group signing terbagi menjadi dua tahap independen yang terpisah:

#### Fase A: Penandatanganan Signer Individual (`signDocument` — Murni Synchronous)
```text
Client (Signer Grup)
  │  POST /api/group-signatures/:documentId/sign
  ▼
[src/routes/groupSignatureRoutes.js] (router.post)
  │  authMiddleware, validateDocumentId, validate
  ▼
[src/controllers/groupSignatureController.js] (signDocument)
  │  Ekstraksi signatureImageUrl, positionX, positionY, pageNumber, auditData
  ▼
[src/application/group-documents/GroupDocumentSignatureUseCases.js] (signDocument)
  ▼
[src/application/group-documents/GroupDocumentSignatureSigningUseCases.js] (signDocument)
  │  1. _validateSignatureImageUrl -> Validasi gambar Base64/HTTPS
  │  2. _resolvePendingGroupSignerOrRetry -> groupDocumentSignerRepository.findPendingByUserAndDoc
  │     (Jika sudah bertanda tangan, return _buildAlreadySignedGroupResponse)
  │  3. _assertGroupDocumentSignable -> documentRepository.findByIdSimple (harus status "pending")
  │  4. groupSignatureRepository.signWithTransaction:
  │     Prisma Interactive Transaction:
  │       * Update/Insert baris tabel signatures_group (status="SIGNED", consentText, signedAt, koordinat)
  │       * Update baris tabel group_document_signers (status="SIGNED")
  │       * Hitung sisa signer pending (pendingCount)
  │  5. _bestEffortAudit -> auditService.log(AuditAction.SIGN_GROUP)
  │  6. _emitSignatureAdded -> Socket.io emit 'group_document_update' ke room group_<groupId>
  │  7. Jika pendingCount === 0:
  │     _notifyAdminsReadyToFinalize -> WhatsAppNotificationService.notifyAdminReadyToFinalize
  ▼
[src/controllers/groupSignatureController.js] (sendSuccess)
  │  HTTP 200 OK: { isComplete: false, remainingSigners: pendingCount, readyToFinalize }
  ▼
Client (Signer)
(CATATAN: File PDF BELUM dibakar pada tahap ini)
```

#### Fase B: Finalisasi Dokumen Grup (`finalizeGroupDocument` — Murni Asynchronous / Job-Only)
```text
Client (Admin Grup / Pengunggah)
  │  POST /api/groups/:groupId/documents/:documentId/finalize
  ▼
[src/routes/groupRoutes.js] (router.post)
  │  authMiddleware, validate, requireIdempotencyKey
  ▼
[src/controllers/groupDocumentController.js] (finalizeDocument)
  │  (Atau via alias POST /api/group-signatures -> groupSignatureController.finalizeGroupDocument)
  ▼
[src/application/group-documents/GroupDocumentUseCases.js] (finalizeGroupDocument)
  ▼
[src/application/group-documents/GroupDocumentFinalizationUseCases.js] (finalizeGroupDocument)
  │  1. documentRepository.findGroupDocumentById -> Ambil metadata dokumen grup & currentVersion
  │  2. groupDocumentPolicy.assertCanFinalize -> Verifikasi user adalah admin grup atau uploader
  │  3. Idempotent check: Jika status dokumen sudah "completed", return _buildAlreadyCompletedResponse
  │  4. groupDocumentSignerRepository.countPendingSigners -> Wajib 0 (jika > 0 throw 400 Bad Request)
  │  5. groupDocumentSignerRepository.countRejectedSigners -> Wajib 0 (jika > 0 throw 400 Bad Request)
  │  6. groupSignatureRepository.findAllByVersionId -> Ambil semua tanda tangan berstatus SIGNED
  │  7. _dedupeSignaturesBySigner -> Hilangkan duplikasi tanda tangan per signer
  │  8. _enqueueGroupFinalizeJob -> signingJobService.enqueueJob (type: "group_finalize")
  │  9. _invalidateGroupDocumentMutationCache -> Invalidate cache mutasi dokumen grup
  ▼
[src/controllers/groupDocumentController.js]
  │  HTTP 202 Accepted: { jobId, status: "queued", mode: "job" }
  ▼
Client (Admin)

[BACKGROUND WORKER LIFECYCLE]
[src/workers/signingJobRunner.js] -> Klaim job type="group_finalize"
  ▼
[src/workers/signingJobProcessor.js] (process)
  │  pdfSigningThreadPool.run -> Worker thread membakar SEMUA tanda tangan sekaligus ke PDF & upload ke B2
  ▼
[src/workers/signingOutcomeHandlers.js] (_handleGroupFinalize)
  │  groupDocumentWorkflowRepository.finalizeGroupOutcomeAtomic (atau fallback transaksi repositori):
  │    * versionRepository.create (Versi baru bertanda tangan lengkap)
  │    * groupSignatureRepository.update (Simpan accessCode pada first group signature)
  │    * documentRepository.update (status="completed", signedFileUrl, currentVersionId)
  │  auditService.log ("SIGN_DOCUMENT_GROUP")
  │  invalidateAffectedCaches (docs:list & cache grup)
  ▼
[src/repository/prisma/PrismaSigningJobRepository.js] (markCompleted)
```

---

## Bagian 5 — Titik Perbedaan

Berikut adalah 7 aspek mendasar di mana Personal Signing, Package Signing, dan Group Signing memiliki perilaku yang berbeda secara signifikan:

- ASPEK: Jumlah Dokumen & Entitas Pembungkus (Aggregate Root)
  - Personal: Memproses tepat 1 dokumen tunggal (`Document`) yang memiliki riwayat versi (`DocumentVersion`). Tidak ada entitas pembungkus paket atau grup.
  - Package: Memproses banyak dokumen sekaligus yang dibungkus dalam satu entitas amplop bernama `SigningPackage` melalui relasi pivot `PackageDocument`.
  - Group: Memproses 1 dokumen (`Document`) yang terikat pada entitas keanggotaan `Group` (`groupId`).
  - BUKTI:
    * Personal: `src/application/documents/DocumentSignatureUseCases.js:87, 194-198` (`addPersonalSignature(userId, documentVersionId, ...)`)
    * Package: `src/application/packages/PackageUseCases.js:158-164` (`createPackageWithDocuments`), `src/application/packages/PackageSigningUseCases.js:66, 157` (`pkg.documents`)
    * Group: `src/application/group-documents/GroupDocumentFinalizationUseCases.js:20-22` (`findGroupDocumentById(documentId, groupId, ...)`), `prisma/schema.prisma:176` (`groupId Int?`)

- ASPEK: Aktor dan Jumlah Penanda Tangan (Signers & Authorization Role)
  - Personal: Tepat 1 penanda tangan, yaitu pemilik dokumen itu sendiri (`document.userId === userId`). Tidak diizinkan ditandatangani oleh user lain.
  - Package: Tepat 1 penanda tangan, yaitu pemilik paket dokumen itu sendiri (`package.userId === userId`), yang menandatangani seluruh item dokumen di dalam paket secara bulk.
  - Group: Banyak penanda tangan (multiple signers) yang ditugaskan secara kolaboratif pada dokumen melalui tabel `group_document_signers`. Akses penandatanganan dan persetujuan diatur oleh role grup (`admin_group`, `member`, `signer`, `viewer`).
  - BUKTI:
    * Personal: `src/application/documents/DocumentSignatureUseCases.js:196-198` (`!isSameId(document.userId, userId) -> SignatureError.Unauthorized`)
    * Package: `src/application/packages/PackageSigningUseCases.js:102-103, 238-250` (`signerId: userId`)
    * Group: `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js:47, 118-122` (`findPendingByUserAndDoc`), `src/domain/GroupDocumentPolicy.js:73-78` (`assertCanFinalize`)

- ASPEK: Waktu dan Mekanisme Pembakaran Tanda Tangan ke PDF (PDF Burn Execution)
  - Personal: Buffer PDF langsung dibakar dengan visual signature, QR code, dan sertifikat P12 saat request penandatanganan dijalankan (baik via sync mode langsung maupun via background job).
  - Package: Buffer PDF dibakar satu per satu untuk setiap item dokumen di dalam paket secara berulang (sequential iteration) saat penandatanganan paket dieksekusi.
  - Group: PDF **TIDAK dibakar** saat penanda tangan menandatangani dokumen (`signDocument` hanya mencatat metadata tanda tangan di DB dan mengubah status signer menjadi `SIGNED`). PDF baru dibakar secara menyeluruh (seluruh tanda tangan digabungkan sekaligus ke atas PDF) pada fase terpisah saat Admin/Uploader memicu `finalizeGroupDocument`.
  - BUKTI:
    * Personal: `src/application/documents/DocumentSignatureUseCases.js:316-324` (`this.pdfService.generateSignedPdf`)
    * Package: `src/application/packages/PackageSigningUseCases.js:180, 275-279` (`_signSinglePackageItem` memanggil `this.pdfService.generateSignedPdf`)
    * Group: `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js:87-92` (hanya memanggil `signWithTransaction` di DB tanpa memanggil `pdfService`), `src/application/group-documents/GroupDocumentFinalizationUseCases.js:60-70` (baru memicu pembakaran PDF via `_enqueueGroupFinalizeJob`)

- ASPEK: Mode Arsitektur Eksekusi: Dual-Mode vs Job-Only Finalization
  - Personal: Mendukung **Dual-Mode** penuh. Jika worker diaktifkan (`SIGNING_JOB_ENABLED=true`), request diarahkan ke antrean job; jika dinonaktifkan, request dieksekusi secara synchronous inline.
  - Package: Mendukung **Dual-Mode** penuh. Dapat berjalan synchronous inline (legacy flow) maupun asynchronous job queue per dokumen.
  - Group: Menerapkan **Split Mode**: Aksi tanda tangan signer individual (`signDocument`) murni **Synchronous** (hanya update status di PostgreSQL), sedangkan aksi finalisasi pembakaran PDF (`finalizeGroupDocument`) adalah **Queue-Only / Job-Only** (opsi sync secara eksplisit diabaikan dan diblokir).
  - BUKTI:
    * Personal: `src/application/documents/DocumentSignatureUseCases.js:100-104` (`const wantsJob = ...; if (wantsJob) return enqueue... else return _executePersonalSigningSync`)
    * Package: `src/application/packages/PackageSigningUseCases.js:80-84, 126` (`const wantsJob = ...; if (wantsJob) return enqueue... else return _executePackageSigningSync`)
    * Group: `src/application/group-documents/GroupDocumentFinalizationUseCases.js:16-18` (`if (signingMode === "sync") logger.warn("[GroupDocumentUseCases] signingMode=sync diabaikan; group finalize sekarang queue-only.")`)

- ASPEK: Tabel Database Penyimpanan Metadata Tanda Tangan
  - Personal: Disimpan pada tabel database `signatures_personal` (Model Prisma: `SignaturePersonal`), berelasi langsung dengan `document_versions` dan `users`.
  - Package: Disimpan pada tabel database `package_signatures` (Model Prisma: `PackageSignature`), berelasi dengan `package_documents` dan `users`.
  - Group: Disimpan pada tabel database `signatures_group` (Model Prisma: `SignatureGroup`), dan ditautkan secara relasional (1-to-1) dengan entitas tugas penanda tangan `group_document_signers`.
  - BUKTI:
    * Personal: `prisma/schema.prisma:239-278` (`model SignaturePersonal`), `src/repository/prisma/PrismaSignatureRepository.js`
    * Package: `prisma/schema.prisma:364-399` (`model PackageSignature`), `src/repository/prisma/PrismaPackageRepository.js:52-67` (`createPackageSignatures`)
    * Group: `prisma/schema.prisma:280-320` (`model SignatureGroup`), `prisma/schema.prisma:461-482` (`model GroupDocumentSigner`), `src/repository/prisma/PrismaGroupSignatureRepository.js`

- ASPEK: Siklus Transisi Status Dokumen & Toleransi Partial Failure
  - Personal: Dokumen berpindah langsung dari `pending`/`draft` menjadi `completed` secara atomik dalam satu langkah penandatanganan. Tidak ada konsep partial failure.
  - Package: Entitas paket berpindah dari `draft` menjadi `completed` jika semua item berhasil, atau menjadi `partial_failure` jika ada satu atau lebih item dokumen yang gagal dibakar (misal batas revisi tercapai). Dokumen yang berhasil tetap berstatus `completed`.
  - Group: Dokumen memiliki siklus hidup bertahap: `draft` → `pending` (saat workflow penandatanganan dibuka) → tetap `pending` meskipun sebagian signer telah menandatangani → `finalizing` (saat job worker memproses penggabungan PDF) → `completed`. Jika salah satu signer menolak (`REJECTED`), dokumen tidak dapat difinalisasi hingga signer tersebut diganti atau dihapus.
  - BUKTI:
    * Personal: `src/application/documents/DocumentSignatureUseCases.js:437` (`status: DocumentStatus.COMPLETED`)
    * Package: `src/application/packages/PackageSigningUseCases.js:197-198` (`const status = results.failed.length === 0 ? "completed" : "partial_failure"; await this.packageRepository.updatePackageStatus(packageId, status);`)
    * Group: `src/application/group-documents/GroupDocumentFinalizationUseCases.js:34-44` (`countPendingSigners`, `countRejectedSigners`), `src/domain/GroupDocumentPolicy.js:80-82` (`if (document.status === DocumentStatus.FINALIZING) throw CommonError.Conflict`)

- ASPEK: Integrasi Real-Time (Socket.io) dan Notifikasi Eksternal (WhatsApp)
  - Personal: Murni request-response HTTP (atau polling job worker). Tidak menggunakan integrasi WebSocket maupun notifikasi WhatsApp.
  - Package: Murni request-response HTTP (atau polling job worker). Tidak menggunakan integrasi WebSocket maupun notifikasi WhatsApp.
  - Group: Terintegrasi penuh dengan real-time WebSocket (`io.to('group_${groupId}').emit('group_document_update', ...)`) untuk menyinkronkan event pergerakan draft, perubahan koordinat, dan penambahan tanda tangan antar anggota grup, serta terhubung dengan `WhatsAppNotificationService` untuk mengirim pesan otomatis ke admin grup saat seluruh penanda tangan telah selesai.
  - BUKTI:
    * Personal: `src/application/documents/DocumentSignatureUseCases.js:25-37` (tidak meng-inject `io` maupun `notificationService`)
    * Package: `src/application/packages/PackageUseCases.js:31-45` (tidak meng-inject `io` maupun `notificationService`)
    * Group: `src/application/group-documents/GroupDocumentSignatureUseCases.js:23-24, 87-98`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js:98-102, 220-250` (`this._emitSignatureAdded`, `this._notifyAdminsReadyToFinalize`)

---

## Bagian 6 — Ambigu & Perlu Klarifikasi

- PERTANYAAN: Berapakah batasan pasti jumlah dokumen yang diizinkan dalam satu paket penandatanganan (Package Signing): 5 dokumen atau 50 dokumen?
  ALASAN: Terjadi perbedaan angka batas maksimal dokumen paket di berbagai lapisan kode:
  1. Pada `src/middleware/uploadMiddleware.js:130`, middleware Multer membatasi array upload file paket maksimal 5 berkas (`uploadPackageDocument.array("documentFiles", 5)`).
  2. Pada controller paginasi `src/controllers/packageController.js:169`, limit default pembacaan paket dibatasi 5 per halaman.
  3. Namun pada `src/config/constants.js:18`, nilai konfigurasi didefinisikan sebesar 50 dokumen: `MAX_PACKAGE_DOCUMENTS: 50`.
  4. Batasan 50 dokumen ini digunakan pada validasi pembuatan paket dari dokumen yang sudah ada di `src/application/packages/PackageUseCases.js:138` (`documentIds.length > limit`) dan batch direct upload di `src/application/packages/PackageUploadUseCases.js:102, 291, 347`.
  Terdapat ambiguitas apakah batas 5 dokumen hanya batas parsial untuk upload HTTP form-data (karena batasan memory Multer), sementara batas kapasitas bisnis envelope sebenarnya adalah 50 dokumen.
  FILE YANG SUDAH DICEK:
  - `src/config/constants.js`
  - `src/middleware/uploadMiddleware.js`
  - `src/controllers/packageController.js`
  - `src/application/packages/PackageUseCases.js`
  - `src/application/packages/PackageUploadUseCases.js`

- PERTANYAAN: Mengapa terdapat dua endpoint rute dan dua method controller yang berbeda untuk memicu finalisasi dokumen grup (`groupDocumentController.finalizeDocument` vs `groupSignatureController.finalizeGroupDocument`), dan apakah endpoint legacy alias akan segera didepresiasi?
  ALASAN: Finalisasi dokumen grup dapat dipanggil melalui dua rute yang berbeda:
  1. Rute standar RESTful: `POST /api/groups/:groupId/documents/:documentId/finalize` di `src/routes/groupRoutes.js:224-232` yang ditangani oleh `groupDocumentController.finalizeDocument`.
  2. Rute legacy alias: `POST /api/group-signatures` di `src/routes/groupSignatureRoutes.js:94-100` yang ditangani oleh `groupSignatureController.finalizeGroupDocument`.
  Kedua controller tersebut mengekstrak parameter dari tempat berbeda (`req.params` vs `req.body`), namun keduanya memanggil method use case yang sama persis: `groupDocumentService.finalizeGroupDocument`. Duplikasi ini menimbulkan ambiguitas kontrak bagi integrasi frontend dan potensi ketidaksinkronan validasi.
  FILE YANG SUDAH DICEK:
  - `src/routes/groupRoutes.js`
  - `src/routes/groupSignatureRoutes.js`
  - `src/controllers/groupDocumentController.js`
  - `src/controllers/groupSignatureController.js`
  - `src/application/group-documents/GroupDocumentUseCases.js`

- PERTANYAAN: Mengapa terjadi inkonsistensi penamaan status tanda tangan antara nilai enum Prisma (`SIGNED`), string literal pada use case (`"final"`), dan fungsi normalisasi status?
  ALASAN: Di `prisma/schema.prisma:642-647`, enum database untuk status tanda tangan adalah `SignatureStatus { DRAFT, PENDING, SIGNED, REJECTED }` (tanpa nilai `final`). Di `src/config/constants.js:58`, terdapat fungsi `normalizeSignatureStatus` yang mengubah status `"FINAL"` menjadi `SIGNATURE_STATUS.SIGNED`. Namun pada logika pengecekan di `src/application/group-documents/GroupDocumentFinalizationUseCases.js:48`, kode memeriksa:
  `signature.status === "SIGNED" || signature.status === "final"`.
  Pengecekan string literal `"final"` menandakan adanya inkonsistensi data historis di mana status pernah disimpan sebagai string non-enum, yang berisiko lolos dari validasi skema Prisma atau type safety database.
  FILE YANG SUDAH DICEK:
  - `prisma/schema.prisma`
  - `src/config/constants.js`
  - `src/config/documentConstants.js`
  - `src/application/group-documents/GroupDocumentFinalizationUseCases.js`

- PERTANYAAN: Bagaimana klien (frontend) menerima notifikasi penyelesaian pembakaran PDF pada Group Finalize jika background worker (`SigningJobProcessor` / `SigningOutcomeHandlers`) tidak memancarkan event Socket.io?
  ALASAN: Di `src/application/group-documents/GroupDocumentFinalizationUseCases.js:16-18`, finalisasi dokumen grup diatur secara kaku sebagai **Job-Only** (`signingMode=sync` diabaikan) dan mengembalikan HTTP 202 Accepted. Namun di `src/workers/signingOutcomeHandlers.js:318-324`, terdapat komentar arsitektural eksplisit:
  *"Worker process tidak memegang Socket.IO instance... Pendekatan via Redis pub/sub adalah follow-up post-rollout (Phase 6 backlog)."*
  Ini berarti saat proses pembakaran PDF selesai di background, tidak ada event WebSocket yang dipancarkan ke room grup. Klien terpaksa melakukan HTTP polling berulang ke `GET /api/signing-jobs/:jobId`, yang tidak konsisten dengan pengalaman real-time pada saat penandatanganan signer di fase sebelumnya.
  FILE YANG SUDAH DICEK:
  - `src/application/group-documents/GroupDocumentFinalizationUseCases.js`
  - `src/workers/signingOutcomeHandlers.js`
  - `src/workers/signingJobProcessor.js`
  - `src/routes/signingJobRoutes.js`

- PERTANYAAN: Mengapa tidak ada mekanisme kompensasi atau rollback transaksional pada dokumen-dokumen yang sudah terlanjur berstatus `completed` ketika terjadi `partial_failure` di pertengahan proses Package Signing?
  ALASAN: Pada eksekusi Package Signing (baik sync di `PackageSigningUseCases.js:157-195` maupun worker di `signingOutcomeHandlers.js:548-572`), dokumen di dalam paket diproses satu per satu secara berurutan. Jika dokumen ke-1 dan ke-2 sukses (versi baru dibuat di database dan status dokumen diubah menjadi `completed`), lalu dokumen ke-3 gagal karena `RevisionLimitReached`:
  1. Status paket diubah menjadi `partial_failure`.
  2. Dokumen ke-1 dan ke-2 tetap berstatus `completed` dan versi barunya telah tersimpan permanen di database.
  Jika user membatalkan atau menghapus paket tersebut, tidak ada mekanisme rollback untuk mengembalikan dokumen ke-1 dan ke-2 ke versi pra-penandatanganan, sehingga integritas status paket sebagai satu kesatuan transaksi (all-or-nothing envelope) menjadi ambigu.
  FILE YANG SUDAH DICEK:
  - `src/application/packages/PackageSigningUseCases.js`
  - `src/application/packages/PackageSigningJobUseCases.js`
  - `src/workers/signingOutcomeHandlers.js`
  - `src/repository/prisma/PrismaPackageRepository.js`
