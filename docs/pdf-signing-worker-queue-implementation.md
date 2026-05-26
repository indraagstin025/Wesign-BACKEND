# Implementasi Queue + Worker Thread untuk PDF Signing

## Tujuan

Target final arsitektur adalah memindahkan semua proses PDF signing berat ke **signing worker service terpisah**. Di dalam service worker tersebut, proses PDF tetap dijalankan lewat **Worker Thread** agar memory PDF bisa dilepas lebih bersih setelah job selesai.

Arsitektur ini dipilih karena:

- API service tetap ringan dan responsif.
- Memory spike PDF signing tidak terjadi di API service.
- Job signing bisa retry, dipantau statusnya, dan tidak hilang hanya karena koneksi frontend putus.
- Worker service bisa di-scale, restart, dan dibatasi memory-nya secara terpisah.
- Worker Thread di dalam worker service membantu melepas memory `pdf-lib`, `@signpdf`, image buffer, dan native allocation setelah job selesai.

Flow yang masuk arsitektur ini:

- personal signing
- group document finalization
- package signing

Flow yang tidak perlu masuk queue:

- upload dokumen awal
- update posisi tanda tangan
- draft/group signer submit
- dashboard/history/listing
- verification metadata
- socket realtime drag/resize

---

## Masalah Saat Ini

Pipeline PDF signing saat ini masih buffer-based:

```text
download PDF buffer
PDFDocument.load
embed signature image
embed/generate audit trail
pdfDoc.save
plainAddPlaceholder
P12 crypto signing
upload signed PDF
```

Tahap tersebut membuat beberapa salinan PDF berada di memory. Untuk package signing, prosesnya bisa terjadi berkali-kali untuk beberapa dokumen. Walaupun sudah dibuat sequential, memory RSS Node.js dapat tetap bertahan tinggi setelah proses selesai.

---

## Arsitektur Final

```text
Frontend
  -> submit personal/group/package signing

API Service
  -> validasi auth dan input awal
  -> create SigningJob
  -> enqueue job
  -> return jobId

Signing Worker Service
  -> claim job dari queue
  -> jalankan PDF signing dalam Worker Thread
  -> upload signed PDF dan audit trail
  -> update dokumen/package/signature DB
  -> update SigningJob completed/failed

Frontend
  -> polling atau socket status job
  -> refresh dokumen/package saat completed
```

Catatan penting:

- API service tidak menerima `signedFileBuffer`.
- API service tidak menghitung hash dari buffer.
- Worker/service signing mengembalikan metadata kecil: URL, hash, access code, audit trail URL.

---

## Bagian Backend yang Perlu Dipindahkan

Semua proses berat sudah terpusat di:

```text
PDFService.generateSignedPdf()
```

Caller yang perlu diubah menjadi enqueue job:

- `SignatureService.addPersonalSignature()`
- `GroupDocumentUseCases.finalizeGroupDocument()`
- `PackageUseCases.signPackage()`

Logic berat yang perlu pindah ke worker:

- download PDF dari Backblaze
- `PDFDocument.load`
- sequential/cached signature image processing
- audit trail generation
- `pdfDoc.save`
- `plainAddPlaceholder`
- crypto signing P12
- upload signed PDF
- upload audit trail separate
- hash signed PDF

---

## Return Contract PDF Signing Core

Core signing tidak boleh mengirim buffer besar ke API service.

Return contract:

```js
{
  publicUrl,
  accessCode,
  signedFileHash,
  auditTrailUrl
}
```

Dampak caller:

- Personal signing memakai `signedFileHash` dari worker.
- Group finalization memakai `signedFileHash` dari worker.
- Package signing memakai `signedFileHash` dan `auditTrailUrl` dari worker.
- `signedFileBuffer` dan `auditTrailBuffer` tidak dipakai di main API flow.

---

## Model Baru Prisma

Tambahkan model berikut ke `prisma/schema.prisma`:

```prisma
model SigningJob {
  id             String           @id @default(uuid()) @db.Uuid
  type           SigningJobType
  status         SigningJobStatus @default(queued)

  userId         String           @map("user_id") @db.Uuid
  documentId     String?          @map("document_id") @db.Uuid
  groupId        Int?             @map("group_id")
  packageId      String?          @map("package_id") @db.Uuid

  idempotencyKey String?          @map("idempotency_key")
  payloadJson    Json            @map("payload_json")
  resultJson     Json?           @map("result_json")
  errorMessage   String?         @map("error_message")
  errorCode      String?         @map("error_code")

  progress       Int              @default(0)
  attemptCount   Int              @default(0) @map("attempt_count")
  maxAttempts    Int              @default(3) @map("max_attempts")

  lockedAt       DateTime?        @map("locked_at")
  lockedBy       String?          @map("locked_by")
  startedAt      DateTime?        @map("started_at")
  completedAt    DateTime?        @map("completed_at")
  failedAt       DateTime?        @map("failed_at")
  cancelledAt    DateTime?        @map("cancelled_at")

  createdAt      DateTime         @default(now()) @map("created_at")
  updatedAt      DateTime         @updatedAt @map("updated_at")

  user           User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  document       Document?        @relation(fields: [documentId], references: [id], onDelete: SetNull)
  group          Group?           @relation(fields: [groupId], references: [id], onDelete: SetNull)
  package        SigningPackage?  @relation(fields: [packageId], references: [id], onDelete: SetNull)

  @@unique([userId, idempotencyKey])
  @@index([userId, createdAt])
  @@index([status, createdAt])
  @@index([type, status])
  @@index([documentId])
  @@index([groupId])
  @@index([packageId])
  @@map("signing_jobs")
}

enum SigningJobType {
  personal
  group_finalize
  package

  @@map("signing_job_type")
}

enum SigningJobStatus {
  queued
  processing
  completed
  failed
  cancelled

  @@map("signing_job_status")
}
```

Catatan:

- `payloadJson` menyimpan input job yang dibutuhkan worker.
- `resultJson` menyimpan hasil kecil seperti `publicUrl`, `accessCode`, `signedFileHash`, `auditTrailUrl`.
- `idempotencyKey` mencegah job duplikat saat frontend retry setelah network putus.
- `idempotencyKey` tidak boleh unique global. Scope aman adalah `@@unique([userId, idempotencyKey])`, karena job existing hanya boleh dikembalikan untuk user yang sama.
- `lockedAt` dan `lockedBy` dipakai worker untuk claim job.
- `attemptCount` dan `maxAttempts` dipakai untuk retry transient error.
- Field Prisma tetap camelCase, tetapi kolom DB memakai snake_case lewat `@map`, mengikuti pola schema yang ada.
- `User`, `Document`, `Group`, dan `SigningPackage` perlu ditambah back-relation array agar relasi Prisma valid:

```prisma
// model User
signingJobs SigningJob[]

// model Document
signingJobs SigningJob[]

// model Group
signingJobs SigningJob[]

// model SigningPackage
signingJobs SigningJob[]
```

---

## Payload Job

Personal signing:

```json
{
  "documentVersionId": "version-id",
  "signatures": [],
  "auditData": {},
  "options": {
    "displayQrCode": true,
    "auditTrailMode": "embedded"
  }
}
```

Group finalization:

```json
{
  "groupId": 1,
  "documentId": "document-id",
  "auditTrailMode": "embedded"
}
```

Package signing:

```json
{
  "packageId": "package-id",
  "signatures": [],
  "userIpAddress": "127.0.0.1",
  "auditTrailMode": "embedded"
}
```

---

## Result Job

Personal/group result:

```json
{
  "documentId": "document-id",
  "versionId": "new-version-id",
  "publicUrl": "signed-documents/...",
  "accessCode": "ABC123",
  "signedFileHash": "sha256",
  "auditTrailUrl": "audit-trails/..."
}
```

Package result:

```json
{
  "packageId": "package-id",
  "status": "completed",
  "success": ["document-id-1"],
  "failed": []
}
```

---

## Endpoint Job

Endpoint submit signing tetap memakai endpoint bisnis yang sudah ada:

```http
POST /api/personal-signature/...
POST /api/packages/:packageId/sign
POST /api/groups/:groupId/documents/:documentId/finalize
```

Saat `SIGNING_JOB_ENABLED=false`, endpoint mengembalikan response sync lama.

Saat `SIGNING_JOB_ENABLED=true`, endpoint yang sama mengembalikan:

```json
{
  "jobId": "job-id",
  "status": "queued"
}
```

Alasan:

- routing frontend tidak perlu pindah besar-besaran
- dual-path feature flag cukup berada di service/use case
- permission dan validasi awal tetap memakai endpoint bisnis existing
- endpoint `/api/signing-jobs/:jobId` hanya dipakai untuk status, retry, dan cancel

Status:

```http
GET /api/signing-jobs/:jobId
```

Response:

```json
{
  "id": "job-id",
  "type": "package",
  "status": "processing",
  "progress": 40,
  "result": null,
  "errorMessage": null,
  "attemptCount": 1,
  "createdAt": "2026-05-26T00:00:00.000Z",
  "startedAt": "2026-05-26T00:00:01.000Z",
  "completedAt": null
}
```

Retry:

```http
POST /api/signing-jobs/:jobId/retry
```

Rules:

- hanya job `failed` yang bisa retry manual
- user harus pemilik job atau admin yang valid
- retry membuat status kembali `queued`

Cancel:

```http
POST /api/signing-jobs/:jobId/cancel
```

Rules:

- v1 hanya mengizinkan cancel untuk job `queued`
- user harus pemilik job atau admin yang valid
- job `processing` tidak di-hard-cancel agar tidak membuat state storage/DB setengah jadi

---

## File Backend yang Perlu Dibuat

Core signing dan worker:

```text
src/services/pdfSigningCore.js
src/workers/pdfSigningThread.js
src/workers/pdfSigningThreadPool.js
src/workers/signingJobRunner.js
src/workers/signingJobProcessor.js
src/errors/workerErrorMapper.js
```

Job API:

```text
src/repository/prisma/PrismaSigningJobRepository.js
src/services/signingJobService.js
src/controllers/signingJobController.js
src/routes/signingJobRoutes.js
```

Tests:

```text
__test__/workers/pdfSigningThreadPool.test.js
__test__/services/signingJobService.test.js
__test__/repository/PrismaSigningJobRepository.test.js
```

---

## File Backend yang Perlu Dimodifikasi

```text
prisma/schema.prisma
src/app.js
src/services/pdfService.js
src/services/signatureService.js
src/application/group-documents/GroupDocumentUseCases.js
src/application/packages/PackageUseCases.js
.env.example
package.json
__test__/services/pdfService.test.js
__test__/services/signatureService.test.js
__test__/services/groupService.test.js
__test__/services/packageService.test.js
__test__/services/idempotentFinalizationGuards.test.js
```

Tujuan perubahan:

- `pdfService.js` menjadi wrapper kompatibilitas atau dipakai hanya oleh worker core.
- personal/group/package service mengubah flow menjadi enqueue job.
- `app.js` melakukan wiring signing job route/service.
- `package.json` menambah script worker.
- `.env.example` menambah konfigurasi queue dan worker.

---

## Environment

```env
SIGNING_JOB_ENABLED=false
SIGNING_WORKER_ID=
SIGNING_JOB_POLL_INTERVAL_MS=1000
SIGNING_JOB_LOCK_TIMEOUT_MS=300000
SIGNING_JOB_HEARTBEAT_INTERVAL_MS=30000
SIGNING_JOB_MAX_ATTEMPTS=3
PDF_SIGNING_THREAD_POOL_SIZE=1
PDF_SIGNING_THREAD_IDLE_TIMEOUT_MS=10000
PDF_SIGNING_THREAD_JOB_TIMEOUT_MS=120000
SIGNING_WORKER_SHUTDOWN_GRACE_MS=30000
```

Default production kecil:

- `PDF_SIGNING_THREAD_POOL_SIZE=1`
- `SIGNING_JOB_MAX_ATTEMPTS=3`
- `SIGNING_JOB_LOCK_TIMEOUT_MS=300000`

Rationale:

- `PDF_SIGNING_THREAD_POOL_SIZE=1` sengaja dipilih sebagai default konservatif untuk Railway 1GB, VPS kecil, dan local development.
- Environment dengan memory lebih besar boleh menaikkan pool size ke `2` atau lebih, tetapi harus dibarengi observability RSS/heap dan queue duration.
- `SIGNING_JOB_LOCK_TIMEOUT_MS` harus lebih besar dari interval heartbeat beberapa kali lipat, supaya package signing panjang tidak direclaim saat worker masih hidup.
- `SIGNING_WORKER_ID` boleh kosong. Jika kosong, worker generate ID unik saat startup dengan format seperti `{hostname}-{pid}-{randomShort}`.
- Saat scale manual, env `SIGNING_WORKER_ID` boleh diisi sendiri, tetapi wajib unik per instance.

---

## Worker Service Script

Tambahkan ke `package.json`:

```json
{
  "scripts": {
    "worker:signing": "node src/workers/signingJobRunner.js"
  }
}
```

Deployment:

- API service menjalankan `npm start`.
- Signing worker service menjalankan `npm run worker:signing`.

---

## Claim Job Strategy

Worker service mengambil job dengan status `queued` atau job `processing` yang lock-nya expired.

Claim harus atomic agar multiple worker tidak memproses job yang sama.

Gunakan salah satu pola Postgres berikut.

Pola transaksi `SELECT ... FOR UPDATE SKIP LOCKED`:

```sql
BEGIN;

SELECT *
FROM signing_jobs
WHERE
  status = 'queued'
  OR (
    status = 'processing'
    AND locked_at < now() - ($lockTimeoutMs * interval '1 millisecond')
  )
ORDER BY created_at ASC
LIMIT 1
FOR UPDATE SKIP LOCKED;

UPDATE signing_jobs
SET
  status = 'processing',
  locked_at = now(),
  locked_by = $workerId,
  started_at = COALESCE(started_at, now()),
  attempt_count = attempt_count + 1,
  updated_at = now()
WHERE id = $jobId
RETURNING *;

COMMIT;
```

Atau satu statement `UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED)`:

```sql
UPDATE signing_jobs
SET
  status = 'processing',
  locked_at = now(),
  locked_by = $1,
  started_at = COALESCE(started_at, now()),
  attempt_count = attempt_count + 1,
  updated_at = now()
WHERE id = (
  SELECT id
  FROM signing_jobs
  WHERE
    status = 'queued'
    OR (
      status = 'processing'
      AND locked_at < now() - ($2 * interval '1 millisecond')
    )
  ORDER BY created_at ASC
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING *;
```

Parameter:

- `$1` = `workerId`
- `$2` / `$lockTimeoutMs` = `SIGNING_JOB_LOCK_TIMEOUT_MS`

Repository Prisma bisa menjalankan query ini dengan `$queryRaw` / `$executeRaw` dalam method khusus, karena Prisma query builder biasa tidak expose `SKIP LOCKED` secara nyaman.

Pseudo-flow worker:

```text
find queued job
claim atomically:
  status = processing
  lockedAt = now
  lockedBy = SIGNING_WORKER_ID
  attemptCount += 1
process job
if success:
  status = completed
  resultJson = result
if transient failure and attemptCount < maxAttempts:
  status = queued
  errorMessage = error
if permanent failure:
  status = failed
```

### Heartbeat Lock

Lock timeout pendek berisiko untuk package besar bila tidak ada heartbeat. Worker wajib refresh lock selama job berjalan:

```text
setInterval setiap 15-30 detik:
  UPDATE signing_jobs
  SET locked_at = now(), updated_at = now()
  WHERE id = $jobId
    AND status = 'processing'
    AND locked_by = $workerId
```

Rules:

- heartbeat dimulai setelah claim berhasil
- heartbeat berhenti saat job completed/failed/cancelled
- bila heartbeat gagal berulang, worker boleh lanjut proses tetapi hasil akhir harus tetap update dengan guard `locked_by`
- lock timeout dipakai hanya untuk reclaim job dari worker yang mati total

Untuk package signing, default yang disarankan:

```env
SIGNING_JOB_LOCK_TIMEOUT_MS=300000
SIGNING_JOB_HEARTBEAT_INTERVAL_MS=30000
```

### Retry Manual vs Auto Reclaim

Endpoint retry manual hanya boleh mengubah job `failed`:

```sql
UPDATE signing_jobs
SET
  status = 'queued',
  locked_at = NULL,
  locked_by = NULL,
  error_message = NULL,
  error_code = NULL,
  failed_at = NULL,
  attempt_count = 0,
  updated_at = now()
WHERE id = $jobId
  AND status = 'failed'
RETURNING *;
```

Jangan izinkan retry manual untuk `processing`, meskipun lock terlihat expired. Reclaim job expired hanya boleh dilakukan oleh worker claim loop agar tidak ada race antara user retry dan worker lama.

Manual retry reset `attemptCount` ke `0`, supaya job yang sudah mencapai `maxAttempts` bisa benar-benar dicoba ulang setelah user/admin memilih retry. Audit attempt lama tetap dilihat dari log dan metric.

Transient error:

- Backblaze timeout
- Redis/network temporary error
- database temporary connection issue
- worker thread timeout/crash

Permanent error:

- encrypted PDF
- invalid PDF
- missing signature configuration
- unauthorized/stale access
- revision limit reached

### Error Code Stabil

`errorCode` harus memakai enum/string stabil agar frontend bisa menentukan apakah tombol retry boleh tampil.

Contoh:

```text
BACKBLAZE_TIMEOUT          retryable
BACKBLAZE_DNS_ERROR        retryable
DATABASE_TIMEOUT           retryable
WORKER_TIMEOUT             retryable
WORKER_CRASH               retryable
PDF_ENCRYPTED              non-retryable
PDF_INVALID                non-retryable
SIGNATURE_CONFIG_MISSING   non-retryable
REVISION_LIMIT_REACHED     non-retryable
UNAUTHORIZED               non-retryable
```

Response job sebaiknya menambahkan:

```json
{
  "errorCode": "BACKBLAZE_TIMEOUT",
  "errorMessage": "Storage sementara tidak bisa diakses.",
  "retryable": true
}
```

---

## Idempotency Key

Idempotency key harus stabil, deterministic, dan tidak bergantung pada urutan key object JavaScript.

Gunakan canonical JSON internal frontend:

```text
canonicalize(value):
  - object: sort keys ascending recursively
  - array: preserve order
  - number coordinate: round to 4 decimals
  - number width/height: round to 4 decimals
  - string: trim only untuk field yang memang user text bebas tidak dipakai sebagai hash payload
```

Setelah canonical JSON dibuat:

```text
draftHash = sha256(canonicalJson)
```

Format key:

```text
personal-sign:{documentId}:{draftHash}
package-sign:{packageId}:{draftHash}
group-finalize:{groupId}:{documentId}:{auditTrailMode}
```

Catatan:

- `draftHash` untuk personal/package harus include posisi, ukuran, halaman, method, category, dan signature image URL/storage key.
- Untuk group finalize, payload signing sudah berasal dari final signatures di backend, jadi key cukup berbasis group/document/mode.
- Backend tetap harus menerima header `Idempotency-Key` atau `X-Idempotency-Key`.
- Backend harus return job existing bila key sama dan user sama.
- Backend Phase 4 wajib menolak submit final signing tanpa idempotency key. Repository tetap boleh menerima `null` untuk pemakaian internal/generic, tetapi endpoint bisnis final signing (`personal`, `package`, `group_finalize`) harus return `400 Bad Request` bila header key tidak ada.

---

## Feature Flag dan Rollout

Tambahkan feature flag agar migrasi bisa rollback cepat:

```env
SIGNING_JOB_ENABLED=false
```

Behavior:

- `false`: backend memakai flow lama sync signing.
- `true`: backend enqueue `SigningJob`.

Rollout:

1. Dark launch model/repository/job endpoint tanpa mengubah signing flow.
2. Enable job flow hanya di local/staging.
3. Enable hanya package signing di production.
4. Enable group finalization.
5. Enable personal signing.
6. Hapus flow lama setelah stabil.

Selama rollout, log harus mencatat mode:

```text
signing_mode=sync|job
job_id=<id>
```

---

## Job Ownership dan Group Finalize

`SigningJob.userId` adalah user yang men-trigger job, bukan selalu owner dokumen.

Rules:

- personal signing: `userId` = signer/pemilik dokumen yang submit
- package signing: `userId` = pemilik package yang submit
- group finalize: `userId` = admin/anggota berizin yang menekan finalize

Untuk group finalize, authorization status/retry/cancel tidak boleh hanya melihat `job.userId`. Endpoint harus cek:

- `job.userId` untuk user yang men-trigger
- `job.groupId` untuk admin group atau role yang berhak melihat/finalize dokumen tersebut
- super admin jika policy backend sudah mendukung

Jika nanti butuh audit lebih eksplisit, field opsional yang bisa ditambahkan:

```prisma
triggeredByUserId String? @map("triggered_by_user_id") @db.Uuid
```

Untuk v1, `userId` sudah dianggap sebagai `triggeredByUserId`.

---

## Cancellation

Status `cancelled` hanya dipakai untuk job yang belum diproses atau masih aman dibatalkan.

Rules:

- user pemilik job boleh cancel job `queued`
- admin valid boleh cancel job group/package sesuai permission
- job `processing` tidak boleh hard-cancel langsung dari API
- untuk processing, API hanya bisa set `cancel_requested=true` bila field itu ditambahkan

Jika ingin cancellation saat processing, tambahkan field:

```prisma
cancelRequested Boolean @default(false) @map("cancel_requested")
```

Worker wajib cek cancellation checkpoint:

- sebelum download PDF
- sebelum upload signed PDF
- sebelum update DB final

Untuk v1, rekomendasi paling aman:

```text
cancel hanya untuk status queued
```

Jika begitu, status `cancelled` tetap berguna tanpa membuat partial write rumit.

---

## Progress Update

Field `progress` harus diisi eksplisit oleh worker.

Personal/group progress:

```text
queued = 0
claimed = 5
loaded metadata = 10
downloaded PDF = 25
embedded signatures = 45
generated audit trail = 60
signed PDF = 80
uploaded result = 90
database finalized = 100
```

Package progress:

```text
totalDocs = N
perDocWeight = 90 / N
base progress = 5
after each document completed:
  progress = 5 + completedDocs * perDocWeight
after package status update:
  progress = 100
```

Progress update query:

```text
UPDATE signing_jobs
SET progress = $progress, updated_at = now()
WHERE id = $jobId
  AND status = 'processing'
  AND locked_by = $workerId
```

Frontend boleh menampilkan progress jika tersedia, tetapi tidak boleh bergantung penuh pada angka progress untuk menentukan selesai. Status tetap source of truth.

---

## Transactional Boundary dan Partial Success

Storage upload dan DB transaction tidak bisa benar-benar atomic. Karena itu worker harus idempotent dan retry-safe.

Gunakan deterministic storage key berbasis job:

```text
signed-documents/{userId}/jobs/{jobId}/{documentId}.pdf
audit-trails/{userId}/jobs/{jobId}/{documentId}.pdf
```

Keuntungan:

- retry job yang sama overwrite key yang sama
- tidak membuat file orphan berulang
- jika DB update gagal setelah upload sukses, retry bisa reuse atau overwrite file yang sama

Success sequence:

```text
1. generate signed PDF
2. upload signed PDF ke deterministic key
3. upload audit trail jika ada
4. buka DB transaction
5. create DocumentVersion
6. update Document / PackageDocument / Package status
7. update accessCode signature
8. mark SigningJob completed
9. commit
```

Jika step 4-8 gagal:

- jangan hapus file langsung sebagai default
- mark job kembali queued jika transient
- retry akan memakai key storage yang sama

Jika permanent failure setelah upload tetapi sebelum DB commit:

- mark failed dan simpan uploaded keys di `resultJson` atau `error metadata`
- cleanup bisa dilakukan oleh cron storage cleanup berbasis job failed/expired

Cron cleanup file orphan di-defer sebagai task post-rollout, bukan bagian wajib Phase 1-3.

Alasan:

- deterministic storage key sudah mencegah orphan berulang pada retry job yang sama
- cleanup otomatis storage perlu observability dulu agar tidak menghapus file yang masih bisa direcover
- risiko utama v1 adalah duplicate processing, bukan storage cleanup

Backlog post-rollout:

```text
storage orphan cleanup cron:
  cari failed/cancelled job yang lebih tua dari N hari
  baca uploaded keys dari resultJson/error metadata
  hapus file storage secara best-effort
  log deleted/skipped/error
```

### Retry dan Unique Hash

`DocumentVersion.signedFileHash` saat ini unique. Retry job tidak boleh membuat versi baru jika DB sebenarnya sudah sempat berhasil pada percobaan sebelumnya.

Saat memproses retry:

- cek `SigningJob.resultJson.versionId` jika pernah terisi
- cek versi dokumen berdasarkan `signedFileHash` jika hash sudah diketahui
- jika versi final sudah ada, return job sebagai `completed` dan jangan create `DocumentVersion` baru

Dalam mode P12 normal, hash biasanya berbeda karena metadata signing time berubah. Tetapi flow tetap harus idempotent karena failure bisa terjadi setelah DB commit tetapi sebelum response atau sebelum job sempat ditandai `completed`.

---

## Worker Thread Strategy

`signingJobProcessor` tidak menjalankan PDF signing langsung. Ia memanggil `pdfSigningThreadPool`.

```text
signingJobProcessor
  -> pdfSigningThreadPool.run(payload)
    -> pdfSigningThread
      -> pdfSigningCore
```

Thread behavior:

- thread pool default 1
- thread idle terminate setelah timeout
- job timeout terminate thread
- thread crash membuat job gagal transient
- log memory menambahkan `threadId`, `jobId`, dan `documentVersionId`
- thread tidak menerima PDF Buffer dari main thread
- worker thread melakukan download sendiri agar tidak ada structured clone/transfer Buffer besar antar thread
- jika suatu saat Buffer harus dikirim antar thread, gunakan transferable `ArrayBuffer`, bukan structured clone default

### Worker Service Required Env

Jika worker service di-deploy terpisah dari API service, worker tetap butuh env yang sama untuk dependency signing.

Contoh env yang wajib ikut disediakan, sesuaikan dengan nama yang dipakai project:

```env
DATABASE_URL=...
DIRECT_URL=...
REDIS_URL=...
REDIS_URL_UPSTASH=...
B2_APPLICATION_KEY_ID=...
B2_APPLICATION_KEY=...
B2_BUCKET_ID=...
B2_BUCKET_NAME=...
B2_ENDPOINT=...
P12_BASE64=...
P12_PASSWORD=...
FRONTEND_URL=...
BACKEND_URL=...
JWT_SECRET=...
ACCESS_TOKEN_SECRET=...
```

Intinya worker harus bisa:

- baca/tulis database
- download/upload Backblaze
- melakukan crypto signing P12
- membuat URL verifikasi/audit trail
- memakai Redis jika queue lock/cache memakai Redis tambahan

---

## Authorization Job Endpoint

`GET /api/signing-jobs/:jobId` dan retry/cancel endpoint wajib punya authorization.

Rules:

- personal: hanya `job.userId`
- package: `job.userId` sebagai pemilik package
- group finalize: `job.userId`, admin group, atau role berizin berdasarkan `job.groupId`
- super admin boleh melihat untuk support/debug bila memang sudah ada policy super admin di backend

Retry rule lebih ketat daripada read/status:

- personal/package retry: hanya `job.userId`
- group finalize retry: hanya `job.userId` yang membuat job awal
- admin group lain boleh melihat status jika berizin, tetapi tidak boleh retry job milik admin lain

Alasan: retry memicu PDF signing baru dan bisa membuat konflik antar admin jika beberapa orang retry job yang sama.

Jangan return `payloadJson` penuh ke frontend karena bisa berisi signature image URL/base64 atau metadata sensitif.

Response frontend hanya:

```json
{
  "id": "job-id",
  "type": "package",
  "status": "processing",
  "progress": 40,
  "result": null,
  "errorCode": null,
  "errorMessage": null,
  "retryable": false,
  "attemptCount": 1,
  "createdAt": "2026-05-26T00:00:00.000Z",
  "startedAt": "2026-05-26T00:00:01.000Z",
  "completedAt": null
}
```

---

## Polling Strategy Frontend

Polling jangan fixed 1 detik selamanya.

Gunakan backoff:

```text
queued:      1000ms -> 2000ms -> 4000ms -> cap 5000ms
processing: 1500ms -> 3000ms -> cap 5000ms
near done/progress changed: reset ke 1500ms
failed/completed/cancelled: stop
```

Jika socket `signing_job_update` ditambahkan:

- socket menjadi fast path
- polling tetap fallback setiap 5-10 detik

---

## Observability

Tambahkan log dan metric:

Metric minimum:

```text
signing_job_queue_depth
signing_job_claimed_total
signing_job_completed_total
signing_job_failed_total
signing_job_retry_total
signing_job_duration_ms
signing_job_wait_ms
pdf_signing_memory_rss_mb
pdf_signing_duration_ms
```

Alert minimum:

- queue depth > threshold selama 10 menit
- job processing > 2x lock timeout
- failed rate > 5% dalam 15 menit
- retry rate naik mendadak
- worker heartbeat tidak update

Log wajib membawa:

```text
jobId
type
documentId
packageId
userId
workerId
threadId
attemptCount
durationMs
```

---

## Dead Letter dan Notifikasi

Jika `attemptCount >= maxAttempts`, job menjadi `failed` permanen.

Worker harus:

- set `failedAt`
- set `errorCode`
- set `errorMessage`
- simpan ringkasan failure di `resultJson`

Frontend:

- tampilkan error
- sediakan retry manual jika error retryable

Backend/admin:

- log warning/error untuk job failed permanen
- optional: kirim notifikasi ke user
- optional: dashboard admin untuk failed jobs

---

## Graceful Shutdown Worker

Saat worker service menerima `SIGTERM`:

```text
1. stop polling job baru
2. jika tidak ada job aktif -> exit
3. jika ada job aktif:
   - tunggu sampai selesai maksimal SIGNING_WORKER_SHUTDOWN_GRACE_MS
   - heartbeat tetap jalan selama drain
4. jika grace habis:
   - hentikan heartbeat
   - exit
   - job akan di-reclaim setelah lock timeout
```

Env:

```env
SIGNING_WORKER_SHUTDOWN_GRACE_MS=30000
```

Jangan mark job failed saat shutdown normal. Biarkan lock timeout/reclaim menangani job yang benar-benar terputus.

---

## Frontend Impact

Frontend harus berubah karena flow menjadi async.

Semua fitur final signing perlu menerima `jobId`:

- personal signing final submit
- package signing submit
- group document finalization

Tidak perlu mengubah:

- drag/drop signature
- resize signature
- update posisi signature
- draft signer submit sebelum final PDF burn

Frontend behavior:

```text
submit signing
receive jobId
show processing modal
poll GET /api/signing-jobs/:jobId
if completed -> refresh document/package
if failed -> show retry
```

Jika enqueue gagal sebelum job tercipta, itu tetap error submit biasa, bukan error job.

Frontend behavior:

- tampilkan error network/server pada submit
- user boleh klik submit ulang
- retry ulang submit memakai idempotency key yang sama
- jangan panggil `retrySigningJob()` karena belum ada `jobId`

Polling awal disarankan setiap 1-2 detik. Socket event bisa ditambahkan setelah polling stabil.

### Frontend Folder yang Terdampak

Root frontend:

```text
C:\Users\Indra\Documents\Documents\Proyek 3 Final\WeSign_Frontend-version2
```

Folder fitur yang perlu disentuh:

```text
src/features/signature
src/features/packages
src/features/groups
src/services
```

### Frontend File Baru yang Disarankan

```text
src/services/signingJobService.js
src/hooks/useSigningJobPolling.js
src/components/SigningJobStatusModal.jsx
```

Alternatif jika ingin scoped per feature:

```text
src/features/signing-jobs/api/signingJobService.js
src/features/signing-jobs/hooks/useSigningJobPolling.js
src/features/signing-jobs/components/SigningJobStatusModal.jsx
```

Rekomendasi: gunakan folder `src/features/signing-jobs` agar logic job async tidak tersebar di personal/package/group.

### API Client Frontend Baru

`signingJobService` minimum:

```js
getSigningJob(jobId)
retrySigningJob(jobId)
```

`cancelSigningJob(jobId)` disiapkan di service frontend, tetapi UI tombol cancel ditunda untuk v1 kecuali benar-benar dibutuhkan.

Alasan:

- backend tetap punya kontrak cancel untuk job `queued`
- UI awal lebih sederhana: queued/processing/completed/failed
- cancel processing tidak didukung v1, jadi tombol cancel bisa membingungkan user jika job cepat berubah dari queued ke processing

Endpoint:

```http
GET /api/signing-jobs/:jobId
POST /api/signing-jobs/:jobId/retry
POST /api/signing-jobs/:jobId/cancel
```

`useSigningJobPolling` behavior:

- input: `jobId`, `enabled`, `intervalMs`, `onCompleted`, `onFailed`
- polling default 1500ms
- stop saat `completed`, `failed`, atau `cancelled`
- expose state: `job`, `isPolling`, `error`, `retry`
- invalidate/refetch feature data saat completed

### Personal Signing Frontend

File yang perlu diubah:

```text
src/features/signature/api/signatureService.js
src/features/signature/hooks/useDocumentSigner.js
src/features/signature/pages/DocumentSigningPage.jsx
```

Perubahan:

- `addPersonalSignature()` tetap memanggil endpoint personal signing, tetapi response baru berisi `jobId`.
- `useDocumentSigner.handleFinalSign()` tidak langsung menampilkan sukses final setelah response submit.
- Setelah submit berhasil:
  - clear draft boleh ditunda sampai job `completed`.
  - set modal/status menjadi `processing`.
  - mulai polling `GET /api/signing-jobs/:jobId`.
- Saat job `completed`:
  - `clearDraft()`.
  - tampilkan sukses.
  - navigate ke `/dashboard/documents`.
- Saat job `failed`:
  - tampilkan error + tombol retry.
  - jangan clear draft agar user bisa retry atau adjust signature.
- Network error setelah enqueue:
  - gunakan idempotency key supaya submit ulang mendapat job yang sama.
  - fallback lama `getDocumentDetail()` tetap boleh dipakai sebagai secondary verification.

Expected submit response baru:

```json
{
  "status": "success",
  "data": {
    "jobId": "job-id",
    "status": "queued"
  }
}
```

### Package Signing Frontend

File yang perlu diubah:

```text
src/features/packages/api/packageService.js
src/features/packages/hooks/useSignPackage.js
src/features/packages/pages/SignPackagePage.jsx
src/features/packages/pages/PackagePreviewPage.jsx
```

Perubahan:

- `signPackage()` return `jobId`, bukan hasil signing final.
- `useSignPackage.handleSubmit()`:
  - build `signaturesPayload` seperti sekarang.
  - submit ke backend.
  - tampilkan modal processing package.
  - polling job.
- Saat job `completed`:
  - `clearDraft()`.
  - `invalidatePackageCache(packageId)`.
  - tampilkan sukses.
  - navigate ke `/dashboard/packages` atau preview package.
- Saat job `failed`:
  - tampilkan daftar error jika `result.failed` tersedia.
  - jangan clear draft.
  - sediakan retry.
- Karena package signing paling lama, UI perlu text yang jelas:

```text
Paket sedang diproses. Anda dapat menunggu sampai proses selesai.
```

### Group / Multisign Frontend

File yang perlu diubah:

```text
src/features/groups/api/groupService.js
src/features/groups/hooks/useGroupSignatureActions.js
src/features/groups/hooks/useGroupSigningPage.js
src/features/groups/hooks/useGroupSocket.js
src/features/groups/pages/GroupSigningPage.jsx
src/features/groups/pages/GroupDetailPage.jsx
```

Yang berubah hanya finalisasi dokumen group:

```text
finalizeGroupDocument(groupId, documentId, auditTrailMode)
```

Yang tidak berubah:

```text
saveDraft()
updateDraftPosition()
deleteDraft()
signDocument()
rejectDocument()
```

Catatan penting:

- `signDocument()` di `groupSignatureService.js` saat ini menyimpan tanda tangan signer sebagai final/draft status, bukan membakar PDF final. Jadi tidak perlu dibuat job kecuali backend nanti mengubah endpoint itu menjadi proses PDF final.
- `handleSaveMySignature()` tetap sinkron seperti sekarang.
- `handleFinalizeDocument()` berubah menjadi enqueue job.

Perubahan `handleFinalizeDocument()`:

- submit finalize.
- receive `jobId`.
- set status modal processing.
- polling job.
- saat `completed`:
  - set `iFinalized=true`.
  - set document status `COMPLETED`.
  - `invalidateGroupCache(groupId)`.
  - `fetchGroupData()`.
  - emit atau tunggu socket `group_document_update`.
  - tampilkan access code dan URL final dari `job.result`.
- saat `failed`:
  - tampilkan modal gagal finalisasi.
  - sediakan retry job.

### Socket vs Polling

Tahap awal gunakan polling dulu agar sederhana dan reliable:

```text
submit -> jobId -> polling status -> completed/failed
```

Socket event bisa ditambah setelah polling stabil:

```text
signing_job_update
```

Payload socket opsional:

```json
{
  "jobId": "job-id",
  "type": "package",
  "status": "completed",
  "progress": 100
}
```

Polling tetap dipertahankan sebagai fallback jika socket disconnect.

### Idempotency di Frontend

Setiap submit final signing harus mengirim idempotency key stabil:

- personal: `personal-sign:{documentId}:{draftHash}`
- package: `package-sign:{packageId}:{draftHash}`
- group finalize: `group-finalize:{groupId}:{documentId}:{auditTrailMode}`

`draftHash` bisa dibuat dari JSON payload signature yang sudah distabilkan.

Tujuan:

- jika internet putus setelah job dibuat, submit ulang tidak membuat job ganda.
- backend bisa return job existing dengan idempotency key yang sama.

### UI State Minimum

Tambahkan status modal reusable:

```text
queued      -> "Menunggu giliran..."
processing  -> "Dokumen sedang diproses..."
completed   -> sukses + action lanjut
failed      -> gagal + action retry
cancelled   -> dibatalkan
```

Untuk package, tampilkan progress bila backend mengisi `progress`.

---

## Tahapan Implementasi

### Phase 1 - Foundation

| Status | Task |
| --- | --- |
| Todo | Tambah model `SigningJob` dan enum di Prisma |
| Todo | Generate Prisma client dan migration |
| Todo | Buat `PrismaSigningJobRepository` |
| Todo | Buat `signingJobService` |
| Todo | Implement atomic claim dengan `FOR UPDATE SKIP LOCKED` |
| Todo | Implement idempotency key lookup/create dengan guard user |
| Todo | Buat endpoint status, retry, dan cancel job |
| Todo | Implement authorization status/retry/cancel job |
| Todo | Wiring route di `app.js` |

### Phase 2 - PDF Signing Core + Thread

| Status | Task |
| --- | --- |
| Todo | Extract logic berat `PDFService._generateSignedPdf` ke `pdfSigningCore` |
| Todo | Ubah return core menjadi `{ publicUrl, accessCode, signedFileHash, auditTrailUrl }` |
| Todo | Buat `pdfSigningThread.js` |
| Todo | Buat `pdfSigningThreadPool.js` |
| Todo | Tambah timeout, crash handling, idle terminate |
| Todo | Tambah log memory dengan `threadId` dan `jobId` |

### Phase 3 - Job Processor

| Status | Task |
| --- | --- |
| Todo | Buat `signingJobRunner.js` |
| Todo | Buat `signingJobProcessor.js` |
| Todo | Implement claim job atomic |
| Todo | Implement heartbeat lock |
| Todo | Implement retry transient/permanent |
| Todo | Implement dead letter failed max attempts |
| Todo | Implement progress update per stage |
| Todo | Implement deterministic storage key untuk retry-safe upload |
| Todo | Implement graceful shutdown |
| Todo | Tambah script `worker:signing` |

### Phase 4 - Migrate Signing Flows

| Status | Task |
| --- | --- |
| Todo | Personal signing enqueue job |
| Todo | Group finalization enqueue job |
| Todo | Package signing enqueue job |
| Todo | Reject submit final signing tanpa `Idempotency-Key` / `X-Idempotency-Key` |
| Todo | Pastikan idempotency key mencegah duplicate job |
| Todo | Pastikan result job berisi metadata final |
| Todo | Pasang feature flag `SIGNING_JOB_ENABLED` dan dual-path rollout |

### Phase 5 - Frontend Async Flow

| Status | Task |
| --- | --- |
| Todo | Buat `src/features/signing-jobs/api/signingJobService.js` |
| Todo | Buat `src/features/signing-jobs/hooks/useSigningJobPolling.js` |
| Todo | Buat `src/features/signing-jobs/components/SigningJobStatusModal.jsx` |
| Todo | Personal signing menerima `jobId` di `useDocumentSigner` |
| Todo | Package signing menerima `jobId` di `useSignPackage` |
| Todo | Group finalization menerima `jobId` di `useGroupSignatureActions` |
| Todo | Tambah polling status job |
| Todo | Tambah polling backoff |
| Todo | Tambah processing modal |
| Todo | Tambah retry failed job |
| Todo | Tambah `cancelSigningJob(jobId)` di frontend service tanpa tombol UI v1 |
| Todo | Refresh data saat completed |
| Todo | Tambah idempotency key di personal/package/group finalize submit |

### Phase 6 - Test dan Rollout

| Status | Task |
| --- | --- |
| Todo | Unit test signing job repository |
| Todo | Unit test signing job service |
| Todo | Unit test PDF thread pool |
| Todo | Test personal signing |
| Todo | Test group finalization |
| Todo | Test package signing 5 dokumen |
| Todo | Test network drop setelah enqueue |
| Todo | Test worker crash/timeout |
| Todo | Test retry manual tidak bisa mengambil job processing |
| Todo | Test job processing tidak direclaim selama heartbeat aktif |
| Todo | Test DB gagal setelah upload storage lalu retry memakai deterministic key |
| Todo | Test Railway/VPS memory API vs worker |
| Todo | Backlog post-rollout: storage orphan cleanup cron |

---

## Acceptance Criteria

- API service tidak menjalankan `pdf-lib`/`@signpdf` heavy signing di request path.
- Semua proses final PDF signing menghasilkan `SigningJob`.
- Frontend bisa mengetahui status job sampai completed/failed.
- Package signing 5 dokumen tidak membuat memory API naik besar.
- Worker service boleh naik memory saat signing, tapi memory API tetap stabil.
- Jika worker mati, job bisa retry.
- Jika frontend network putus setelah enqueue, retry tidak membuat job duplikat.
- Hasil dokumen final tetap punya signed file URL, signed hash, audit trail URL, dan access code.
