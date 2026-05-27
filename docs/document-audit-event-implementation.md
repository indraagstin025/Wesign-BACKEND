# Document Audit Event Implementation

## Summary

Dokumen ini adalah rencana implementasi audit trail dokumen setelah Phase 6 dari `pdf-signing-worker-queue-implementation.md` selesai.

Tujuan utamanya bukan mengurangi memory PDF signing, tetapi membuat audit trail dokumen lebih kuat, lengkap, dan dapat dipakai sebagai sumber resmi untuk:

- sertifikat atau audit trail yang di-embed ke PDF final,
- audit trail PDF terpisah,
- halaman verifikasi dokumen,
- riwayat aktivitas dokumen di UI,
- investigasi bila terjadi dispute.

Implementasi dibuat additive. Artinya, model dan flow lama tetap dipertahankan:

- `AuditLog` tetap dipakai untuk audit umum aplikasi.
- `SigningJob` tetap dipakai untuk async signing queue.
- `DocumentVersion.auditTrailUrl` tetap dipakai untuk menyimpan URL audit trail PDF.
- `pdfSigningCore` dan worker thread tetap menjadi heavy PDF signing path.

Model baru `DocumentAuditEvent` akan menjadi sumber kronologi dokumen yang append-only.

---

## Current State

Saat ini sistem sudah memiliki beberapa bagian yang berhubungan dengan audit trail:

| Komponen | Fungsi Saat Ini |
| --- | --- |
| `AuditLog` | Log umum aplikasi seperti login, delete document, sign document |
| `DocumentVersion.hash` | Hash dokumen versi awal atau versi yang disimpan |
| `DocumentVersion.signedFileHash` | Hash PDF final yang sudah ditandatangani |
| `DocumentVersion.auditTrailUrl` | URL audit trail PDF terpisah bila mode separate |
| `SignaturePersonal` | Data tanda tangan personal |
| `SignatureGroup` | Data tanda tangan group/multisign |
| `PackageSignature` | Data tanda tangan package |
| `GroupDocumentSigner` | Data signer yang ditugaskan pada dokumen group |
| `AuditTrailGenerator` | Generator halaman audit trail/sertifikat PDF |

Keterbatasan saat ini:

- Tidak ada model khusus untuk kronologi dokumen.
- `AuditLog` terlalu umum dan tidak cukup detail untuk audit dokumen.
- `AuditTrailGenerator` membaca data dari document version dan signature payload, bukan dari event historis.
- Aktivitas seperti dokumen dilihat, signer assigned, verification attempted, dan integrity valid/invalid belum tercatat sebagai event dokumen.
- Untuk group/multisign, setiap signer confirm belum menjadi event audit yang eksplisit.

---

## Target Architecture

Target arsitektur:

```text
Business Flow
  -> DocumentAuditTrailService.record(...)
  -> DocumentAuditEvent append-only row

Signing Worker
  -> pdfSigningCore generates signed PDF
  -> signingOutcomeHandlers creates DocumentVersion
  -> DocumentAuditTrailService records DOCUMENT_SIGNED / DOCUMENT_COMPLETED

AuditTrailGenerator
  -> reads document + version + signer data + document audit events
  -> renders summary certificate or detailed audit trail
```

Sumber kebenaran:

| Data | Source of Truth |
| --- | --- |
| PDF final URL | `DocumentVersion.url` |
| PDF final hash | `DocumentVersion.signedFileHash` |
| Audit trail PDF URL | `DocumentVersion.auditTrailUrl` |
| Kronologi dokumen | `DocumentAuditEvent` |
| Status job async | `SigningJob` |
| Log aplikasi umum | `AuditLog` |

---

## Database Changes

### New Enum

Tambahkan enum baru:

```prisma
enum DocumentAuditEventType {
  DOCUMENT_UPLOADED
  SIGN_REQUEST_CREATED
  SIGNER_ASSIGNED
  INVITATION_SENT
  DOCUMENT_VIEWED
  SIGNATURE_PLACED
  SIGNATURE_UPDATED
  SIGNING_CONFIRMED
  DOCUMENT_SIGNED
  SIGNATURE_REJECTED
  SIGN_REQUEST_CANCELLED
  DOCUMENT_COMPLETED
  DOCUMENT_DOWNLOADED
  VERIFICATION_ATTEMPTED
  INTEGRITY_VALID
  INTEGRITY_INVALID

  @@map("document_audit_event_type")
}
```

Catatan:

- `SIGNATURE_PLACED` dan `SIGNATURE_UPDATED` tidak boleh dicatat pada setiap pixel drag/resize.
- Untuk draft movement, catat hanya saat posisi disimpan final, drag stop, resize stop, atau submit signing.
- `SIGNING_CONFIRMED` adalah event user klik confirm/sign.
- `DOCUMENT_SIGNED` adalah event PDF final berhasil dibuat.
- `DOCUMENT_COMPLETED` adalah event status dokumen menjadi completed.

### New Model

Tambahkan model baru:

```prisma
model DocumentAuditEvent {
  id        String                 @id @default(uuid()) @db.Uuid
  eventType DocumentAuditEventType @map("event_type")

  documentId        String  @map("document_id") @db.Uuid
  documentVersionId String? @map("document_version_id") @db.Uuid

  actorId    String? @map("actor_id") @db.Uuid
  actorName  String? @map("actor_name")
  actorEmail String? @map("actor_email")

  signaturePersonalId String? @map("signature_personal_id") @db.Uuid
  signatureGroupId    String? @map("signature_group_id") @db.Uuid
  packageSignatureId  String? @map("package_signature_id") @db.Uuid
  signingJobId        String? @map("signing_job_id") @db.Uuid

  groupId   Int?    @map("group_id")
  packageId String? @map("package_id") @db.Uuid

  description String?
  ipAddress   String? @map("ip_address")
  userAgent   String? @map("user_agent")

  hashBefore String? @map("hash_before")
  hashAfter  String? @map("hash_after")

  metadata Json?

  createdAt DateTime @default(now()) @map("created_at")

  document        Document         @relation(fields: [documentId], references: [id], onDelete: Cascade)
  documentVersion DocumentVersion? @relation(fields: [documentVersionId], references: [id], onDelete: SetNull)
  actor           User?            @relation(fields: [actorId], references: [id], onDelete: SetNull)

  @@index([documentId, createdAt])
  @@index([documentVersionId])
  @@index([eventType])
  @@index([actorId])
  @@index([signingJobId])
  @@index([groupId])
  @@index([packageId])
  @@map("document_audit_events")
}
```

### Existing Model Relation Additions

Tambahkan relasi:

```prisma
model Document {
  auditEvents DocumentAuditEvent[]
}

model DocumentVersion {
  auditEvents DocumentAuditEvent[]
}

model User {
  documentAuditEvents DocumentAuditEvent[]
}
```

Nama relation bisa dibuat eksplisit bila Prisma meminta disambiguation.

### GroupDocumentSigner Lifecycle Fields

Tambahkan field opsional:

```prisma
model GroupDocumentSigner {
  invitedAt  DateTime? @map("invited_at")
  viewedAt   DateTime? @map("viewed_at")
  signedAt   DateTime? @map("signed_at")
  rejectedAt DateTime? @map("rejected_at")
}
```

Field ini tidak menggantikan `SignatureGroup.signedAt`. Tujuannya untuk lifecycle signer request.

---

## Backend Files to Add

### Repository

File baru:

```text
src/repository/prisma/PrismaDocumentAuditEventRepository.js
```

Method awal:

```js
create(data)
createMany(events)
findByDocumentId(documentId, options)
findByDocumentVersionId(documentVersionId, options)
findLatestByDocumentId(documentId, options)
```

Catatan implementasi:

- Event bersifat append-only.
- Tidak perlu method update untuk v1.
- Bila event gagal dicatat di non-critical flow, log warning dan lanjut.
- Untuk event critical seperti `DOCUMENT_SIGNED` dan `DOCUMENT_COMPLETED`, kegagalan log sebaiknya tetap terlihat di log error, tetapi jangan membuat hasil signing sukses menjadi gagal kecuali diputuskan sebagai hard requirement.

### Service

File baru:

```text
src/services/documentAuditTrailService.js
```

Tanggung jawab:

- normalize input event,
- ambil `ipAddress` dan `userAgent` dari `req`,
- snapshot `actorName` dan `actorEmail`,
- isi `documentId`, `documentVersionId`, `signingJobId`, `hashBefore`, `hashAfter`,
- simpan metadata JSON,
- sediakan helper khusus untuk event umum.

Contoh API service:

```js
await documentAuditTrailService.record({
  eventType: "SIGNING_CONFIRMED",
  documentId,
  documentVersionId,
  actorId: userId,
  signatureGroupId,
  description: "Signer confirmed group signature.",
  metadata: {
    pageNumber,
    positionX,
    positionY,
    width,
    height,
    method,
  },
  req,
});
```

Helper opsional:

```js
recordUploaded(...)
recordSignerAssigned(...)
recordDocumentViewed(...)
recordSigningConfirmed(...)
recordDocumentSigned(...)
recordVerification(...)
```

---

## Event Capture Map

### Document Upload

Lokasi kandidat:

```text
src/application/documents/DocumentUseCases.js
src/application/group-documents/GroupDocumentUseCases.js
src/application/packages/PackageUseCases.js
```

Event:

| Event | Kapan |
| --- | --- |
| `DOCUMENT_UPLOADED` | Setelah `Document` dan `DocumentVersion` awal berhasil dibuat |

Metadata:

```json
{
  "fileName": "contract.pdf",
  "mimeType": "application/pdf",
  "sizeBytes": 123456,
  "versionId": "..."
}
```

### Group Signer Assignment

Lokasi kandidat:

```text
src/repository/prisma/PrismaGroupDocumentSignerRepository.js
src/application/group-documents/GroupDocumentUseCases.js
```

Event:

| Event | Kapan |
| --- | --- |
| `SIGN_REQUEST_CREATED` | Saat request signing group dibuat |
| `SIGNER_ASSIGNED` | Untuk setiap signer yang ditambahkan |
| `INVITATION_SENT` | Jika email/notification invitation benar-benar dikirim |

Update field:

```text
GroupDocumentSigner.invitedAt
```

### Document Viewed

Lokasi kandidat:

```text
group signing detail endpoint
personal signing detail endpoint
verification endpoint, bila relevan
```

Event:

| Event | Kapan |
| --- | --- |
| `DOCUMENT_VIEWED` | Saat signer membuka halaman signing |

Update field:

```text
GroupDocumentSigner.viewedAt
```

Catatan:

- Hindari mencatat event view terlalu sering.
- Gunakan dedupe window, misalnya hanya satu `DOCUMENT_VIEWED` per signer per dokumen per 15 menit, atau hanya first view.

### Signature Placement

Event:

| Event | Kapan |
| --- | --- |
| `SIGNATURE_PLACED` | Saat signature draft pertama kali punya posisi valid |
| `SIGNATURE_UPDATED` | Saat posisi final berubah setelah drag/resize stop |

Catatan:

- Jangan log setiap socket event.
- Jangan log setiap mousemove.
- Untuk v1, event ini boleh ditunda dan cukup catat posisi di `SIGNING_CONFIRMED`.

### Personal Signing Confirmed

Lokasi kandidat:

```text
src/services/signatureService.js
src/workers/signingOutcomeHandlers.js
```

Event:

| Event | Kapan |
| --- | --- |
| `SIGNING_CONFIRMED` | User submit personal signature |
| `DOCUMENT_SIGNED` | Worker selesai generate signed PDF |
| `DOCUMENT_COMPLETED` | Document status menjadi completed |

### Group Signing Confirmed

Lokasi kandidat:

```text
src/services/groupSignatureService.js
src/repository/prisma/PrismaGroupSignatureRepository.js
src/application/group-documents/GroupDocumentUseCases.js
src/workers/signingOutcomeHandlers.js
```

Event:

| Event | Kapan |
| --- | --- |
| `SIGNING_CONFIRMED` | Signer submit tanda tangan group |
| `DOCUMENT_SIGNED` | Admin finalize dan worker selesai generate PDF final |
| `DOCUMENT_COMPLETED` | Document status menjadi completed |

Update field:

```text
GroupDocumentSigner.signedAt
```

Catatan:

- Untuk multisign, jangan ubah arsitektur menjadi satu `DocumentVersion` per signer dulu.
- Per signer cukup dicatat sebagai event `SIGNING_CONFIRMED`.
- Satu final `DocumentVersion` tetap dibuat saat group finalize.

### Package Signing

Lokasi kandidat:

```text
src/application/packages/PackageUseCases.js
src/workers/signingOutcomeHandlers.js
```

Event:

| Event | Kapan |
| --- | --- |
| `SIGNING_CONFIRMED` | User submit package signing |
| `DOCUMENT_SIGNED` | Per item PDF final berhasil dibuat |
| `DOCUMENT_COMPLETED` | Per item document completed |

Catatan:

- Event dibuat per `documentId`.
- Tambahkan `packageId` di event.
- Jika satu item gagal, event failed detail bisa disimpan di `metadata` atau ditambahkan enum baru di fase berikutnya.

### Rejection and Cancellation

Event:

| Event | Kapan |
| --- | --- |
| `SIGNATURE_REJECTED` | Signer reject document |
| `SIGN_REQUEST_CANCELLED` | Admin/user membatalkan request |

Update field:

```text
GroupDocumentSigner.rejectedAt
```

### Verification

Lokasi kandidat:

```text
src/services/verificationService.js
```

Event:

| Event | Kapan |
| --- | --- |
| `VERIFICATION_ATTEMPTED` | User mencoba verifikasi QR/access code/upload file |
| `INTEGRITY_VALID` | Hash uploaded file cocok dengan `signedFileHash` |
| `INTEGRITY_INVALID` | Hash uploaded file tidak cocok |

Catatan:

- Untuk public verification tanpa login, `actorId` boleh null.
- Simpan IP/user-agent dan method di `metadata`.
- Jangan expose full IP di UI publik.

### Download

Lokasi kandidat:

```text
src/application/documents/DocumentUseCases.js
```

Event:

| Event | Kapan |
| --- | --- |
| `DOCUMENT_DOWNLOADED` | User meminta signed URL/download final PDF atau audit trail |

Catatan:

- Bisa dipasang hanya untuk final PDF dulu.
- Audit trail PDF download bisa diberi metadata `{ "kind": "audit_trail" }`.

---

## Worker Queue Integration

Integrasi dengan worker/queue harus tetap kecil dan terkontrol.

### signingOutcomeHandlers.js

Tambahkan dependency:

```js
documentAuditTrailService
```

Pada success personal/group/package:

1. Buat atau reuse `DocumentVersion`.
2. Update `Document` menjadi completed.
3. Record event:

```text
DOCUMENT_SIGNED
DOCUMENT_COMPLETED
```

Metadata minimal:

```json
{
  "signingJobId": "...",
  "signedFileUrl": "...",
  "auditTrailUrl": "...",
  "accessCode": "...",
  "auditTrailMode": "embedded"
}
```

Hash:

```text
hashBefore = sourceVersion.hash
hashAfter = workerResult.signedFileHash
```

### pdfSigningCore.js

Untuk fase awal, jangan langsung membuat `pdfSigningCore` query event sendiri.

Lebih aman:

1. `signingOutcomeHandlers` mencatat event setelah worker selesai.
2. `pdfSigningCore` tetap menerima payload audit summary seperti sekarang.
3. Refactor `AuditTrailGenerator` ke event-based dilakukan di fase terpisah.

Alasan:

- Worker sudah cukup kompleks.
- Event `DOCUMENT_SIGNED` baru bisa dicatat setelah `signedFileHash` tersedia.
- Embedded audit trail dibuat sebelum final signed hash selesai, jadi tidak semua data final bisa masuk ke embedded page.

---

## AuditTrailGenerator Changes

### Phase Awal

Pertahankan generator lama.

Tambahkan adapter baru:

```text
src/services/documentAuditTrailAssembler.js
```

Tugas assembler:

- mengambil `Document`,
- mengambil `DocumentVersion`,
- mengambil signer data,
- mengambil `DocumentAuditEvent`,
- membentuk `auditData` yang kompatibel dengan `AuditTrailGenerator`.

### Embedded vs Separate

Rekomendasi:

| Mode | Isi |
| --- | --- |
| `embedded` | Sertifikat ringkas: document id, signer summary, QR, access code, hash awal bila ada |
| `separate` | Audit trail detail: timeline event, signer lifecycle, hash before/after, verification info |

Catatan:

- `signedHash` final paling akurat untuk audit trail separate.
- Embedded audit trail dibuat sebelum signed PDF final selesai, jadi tidak ideal untuk timeline lengkap.

---

## Frontend Impact

Untuk fase awal, frontend tidak perlu berubah besar.

Perubahan opsional:

- tampilkan timeline audit di detail dokumen,
- tampilkan audit events di halaman verification,
- tambahkan tombol download audit trail bila `DocumentVersion.auditTrailUrl` tersedia,
- tampilkan status signer lifecycle seperti viewed/signed/rejected.

Folder kandidat:

```text
WeSign_Frontend-version2/src/features/groups
WeSign_Frontend-version2/src/features/packages
WeSign_Frontend-version2/src/features/signature
```

API frontend baru hanya diperlukan bila timeline audit ingin ditampilkan:

```text
GET /api/documents/:documentId/audit-events
GET /api/groups/:groupId/documents/:documentId/audit-events
```

Untuk v1, endpoint ini bisa backend-only dulu.

---

## API Endpoint Candidates

Endpoint admin/user authenticated:

```text
GET /api/documents/:documentId/audit-events
GET /api/groups/:groupId/documents/:documentId/audit-events
```

Authorization:

- document owner boleh melihat,
- group admin/member yang punya akses dokumen boleh melihat,
- signer yang ditugaskan boleh melihat event dokumen terkait,
- superadmin boleh melihat untuk support/investigation.

Public verification:

```text
GET /api/verify/:signatureId/audit-summary
```

Catatan:

- Public endpoint hanya expose summary.
- Mask IP dan user-agent.
- Jangan expose metadata internal seperti storage key, signing job internal error, atau full request payload.

---

## Privacy and Security Rules

Data yang boleh disimpan full di DB:

- IP address,
- user-agent,
- signer email,
- actor ID,
- hash before/after,
- signing job ID.

Data yang ditampilkan di PDF publik sebaiknya dimasking:

| Data | Tampilan Publik |
| --- | --- |
| IP address | `36.84.xxx.xxx` atau `masked` |
| User-agent | Browser + OS ringkas |
| Email | boleh full untuk signer, atau masked sesuai kebutuhan |
| Internal job ID | tidak perlu ditampilkan kecuali di audit trail internal |
| Storage key | jangan tampilkan |

---

## Rollout Strategy

Gunakan feature flag:

```env
DOCUMENT_AUDIT_EVENT_ENABLED=false
DOCUMENT_AUDIT_EVENT_STRICT=false
```

Makna:

- `DOCUMENT_AUDIT_EVENT_ENABLED=true`: mulai menulis event.
- `DOCUMENT_AUDIT_EVENT_STRICT=true`: event critical gagal bisa membuat flow gagal.

Rekomendasi awal:

```env
DOCUMENT_AUDIT_EVENT_ENABLED=true
DOCUMENT_AUDIT_EVENT_STRICT=false
```

Dengan begitu audit event tidak merusak signing flow bila ada bug awal.

---

## Implementation Phases

### Audit Phase 1 - Database Foundation

| Status | Task |
| --- | --- |
| Todo | Tambah enum `DocumentAuditEventType` |
| Todo | Tambah model `DocumentAuditEvent` |
| Todo | Tambah relasi di `Document`, `DocumentVersion`, dan `User` |
| Todo | Tambah lifecycle field di `GroupDocumentSigner` |
| Todo | Generate migration |
| Todo | Jalankan `prisma format` dan `prisma validate` |
| Todo | Pastikan migration tidak mengubah/drop kolom lama |

### Audit Phase 2 - Repository and Service

| Status | Task |
| --- | --- |
| Todo | Buat `PrismaDocumentAuditEventRepository` |
| Todo | Buat `DocumentAuditTrailService` |
| Todo | Tambah helper request fingerprint IP/user-agent |
| Todo | Tambah actor snapshot name/email |
| Todo | Tambah config `DOCUMENT_AUDIT_EVENT_ENABLED` |
| Todo | Tambah config `DOCUMENT_AUDIT_EVENT_STRICT` |
| Todo | Inject service di `app.js` |

### Audit Phase 3 - Capture Core Events

| Status | Task |
| --- | --- |
| Todo | Record `DOCUMENT_UPLOADED` setelah upload dokumen |
| Todo | Record `SIGN_REQUEST_CREATED` saat request signing dibuat |
| Todo | Record `SIGNER_ASSIGNED` saat signer group ditambahkan |
| Todo | Record `SIGNING_CONFIRMED` saat personal signing submit |
| Todo | Record `SIGNING_CONFIRMED` saat group signer submit |
| Todo | Record `SIGNING_CONFIRMED` saat package signing submit |
| Todo | Record `SIGNATURE_REJECTED` saat signer reject |
| Todo | Update `GroupDocumentSigner.signedAt` saat group signer signed |
| Todo | Update `GroupDocumentSigner.rejectedAt` saat group signer rejected |

### Audit Phase 4 - Worker Outcome Events

| Status | Task |
| --- | --- |
| Todo | Inject `DocumentAuditTrailService` ke `signingOutcomeHandlers` |
| Todo | Record `DOCUMENT_SIGNED` setelah final `DocumentVersion` dibuat |
| Todo | Record `DOCUMENT_COMPLETED` setelah document status completed |
| Todo | Isi `hashBefore` dari source version |
| Todo | Isi `hashAfter` dari `workerResult.signedFileHash` |
| Todo | Isi `signingJobId` di event |
| Todo | Pastikan retry idempotent tidak membuat duplicate event berlebihan |

### Audit Phase 5 - Verification and Download Events

| Status | Task |
| --- | --- |
| Todo | Record `VERIFICATION_ATTEMPTED` di `verificationService` |
| Todo | Record `INTEGRITY_VALID` saat file hash cocok |
| Todo | Record `INTEGRITY_INVALID` saat file hash tidak cocok |
| Todo | Record `DOCUMENT_DOWNLOADED` saat final PDF signed URL diminta |
| Todo | Record audit trail PDF download bila dibutuhkan |

### Audit Phase 6 - Audit Trail PDF Refactor

| Status | Task |
| --- | --- |
| Todo | Buat `documentAuditTrailAssembler` |
| Todo | Query event berdasarkan `documentId` dan `documentVersionId` |
| Todo | Build audit summary untuk embedded certificate |
| Todo | Build detailed timeline untuk separate audit trail |
| Todo | Mask IP/user-agent untuk PDF publik |
| Todo | Pastikan `AuditTrailGenerator` tetap backward-compatible |
| Todo | Test personal/group/package audit trail output |

### Audit Phase 7 - Optional UI and API

| Status | Task |
| --- | --- |
| Todo | Tambah endpoint authenticated audit events |
| Todo | Tambah authorization audit events |
| Todo | Tambah UI timeline di group document detail |
| Todo | Tambah UI timeline di personal/package detail bila dibutuhkan |
| Todo | Tambah public audit summary di verification page |

---

## Idempotency and Duplicate Event Rules

Karena signing worker bisa retry, event tertentu harus aman terhadap retry.

Rekomendasi v1:

- Tidak perlu unique constraint kompleks dulu.
- Saat membuat event terminal dari worker, cek apakah event dengan `documentId`, `documentVersionId`, `eventType`, dan `signingJobId` sudah ada.
- Jika sudah ada, skip create.

Repository helper opsional:

```js
findExistingTerminalEvent({ documentId, documentVersionId, eventType, signingJobId })
```

Event yang perlu dedupe:

```text
DOCUMENT_SIGNED
DOCUMENT_COMPLETED
```

Event yang boleh berulang:

```text
DOCUMENT_VIEWED
VERIFICATION_ATTEMPTED
DOCUMENT_DOWNLOADED
```

---

## Testing Plan

### Unit Test

| Status | Test |
| --- | --- |
| Todo | Repository create event |
| Todo | Repository find by document |
| Todo | Service disabled flag tidak menulis event |
| Todo | Service strict=false tidak menggagalkan flow saat repository error |
| Todo | Actor snapshot tersimpan |
| Todo | IP/user-agent tersimpan dari request |
| Todo | Terminal event dedupe bekerja |

### Integration Test

| Status | Test |
| --- | --- |
| Todo | Upload dokumen menghasilkan `DOCUMENT_UPLOADED` |
| Todo | Assign signer menghasilkan `SIGNER_ASSIGNED` |
| Todo | Group signer submit menghasilkan `SIGNING_CONFIRMED` |
| Todo | Group finalize worker menghasilkan `DOCUMENT_SIGNED` dan `DOCUMENT_COMPLETED` |
| Todo | Personal signing menghasilkan event lengkap |
| Todo | Package signing menghasilkan event per dokumen |
| Todo | Verification valid menghasilkan `VERIFICATION_ATTEMPTED` dan `INTEGRITY_VALID` |
| Todo | Verification invalid menghasilkan `VERIFICATION_ATTEMPTED` dan `INTEGRITY_INVALID` |

### Manual Test

| Status | Test |
| --- | --- |
| Todo | Personal signing dengan audit trail embedded |
| Todo | Personal signing dengan audit trail separate |
| Todo | Group multisign 2 signer lalu finalize |
| Todo | Package signing 5 dokumen |
| Todo | Worker retry tidak membuat duplicate terminal event |
| Todo | Public verification tidak menampilkan IP full |
| Todo | Audit trail PDF tetap berhasil dibuat saat event kosong atau incomplete |

---

## Acceptance Criteria

- Ada model `DocumentAuditEvent` sebagai audit trail dokumen append-only.
- `AuditLog` lama tetap berjalan dan tidak dipakai sebagai sumber sertifikat PDF.
- Personal signing mencatat event minimal `SIGNING_CONFIRMED`, `DOCUMENT_SIGNED`, dan `DOCUMENT_COMPLETED`.
- Group signing mencatat event signer confirm per signer dan finalization event saat PDF selesai dibuat.
- Package signing mencatat event per dokumen item.
- Verification mencatat attempt dan hasil integrity.
- Worker/queue signing tetap berjalan seperti Phase 6.
- Audit event gagal tidak merusak signing flow pada mode `DOCUMENT_AUDIT_EVENT_STRICT=false`.
- Audit trail PDF tetap backward-compatible.
- Separate audit trail bisa memakai timeline event yang lebih lengkap.

---

## Non-Goals for Initial Implementation

Hal berikut tidak dikerjakan di fase awal:

- Mengubah group/multisign menjadi satu `DocumentVersion` per signer.
- Menghapus `AuditLog`.
- Mengganti total desain `AuditTrailGenerator`.
- Menampilkan semua audit event di frontend.
- Membuat full legal evidence dashboard.
- Membuat event sourcing untuk seluruh domain aplikasi.

---

## Notes for Future Improvement

Jika audit trail sudah stabil, pertimbangkan:

- hash chain antar audit event,
- signed audit manifest JSON,
- export audit trail sebagai JSON selain PDF,
- admin dashboard untuk dispute investigation,
- retention policy audit events,
- storage cleanup untuk audit trail orphan,
- public verification timeline yang lebih kaya tetapi tetap masked.
