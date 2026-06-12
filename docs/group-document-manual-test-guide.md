# Group Document Manual Test Guide

Panduan ini khusus untuk test manual perubahan group document:

- write-access policy;
- workflow atomik create, assign, unassign, update signer;
- status `finalizing`;
- finalize group via signing job queue;
- cancel, failed, retry, dan worker success.

## 1. Persiapan Local

Pastikan `.env` backend mengarah ke database local.

Jalankan database migration check:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\Backend-DigiSign"
npx prisma migrate status
```

Expected:

```text
Database schema is up to date!
```

Jalankan API:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\Backend-DigiSign"
npm run dev
```

Jalankan worker di terminal kedua:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\Backend-DigiSign"
npm run worker:signing
```

Jalankan frontend di terminal ketiga:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\WeSign_Frontend-version2"
npm run dev
```

## 2. Data Test yang Dibutuhkan

Siapkan minimal:

| Akun | Kondisi |
| --- | --- |
| Uploader | Member grup, pemilik dokumen |
| Admin Grup | Role `admin_group` di grup |
| Signer | Member grup dan masuk daftar signer |
| Member Biasa | Member grup, bukan uploader/admin |
| Non-Member | Tidak tergabung di grup |

Siapkan juga:

- satu grup aktif;
- satu file PDF normal;
- satu dokumen personal `draft`;
- token login untuk masing-masing akun jika test via API/Postman.

Gunakan base URL sesuai local Anda, contoh:

```text
http://localhost:3000
```

Header umum API:

```http
Authorization: Bearer <token>
Content-Type: application/json
```

Untuk upload multipart, jangan set `Content-Type` manual di Postman. Biarkan
Postman/browser membuat boundary.

## 3. Smoke Test Paling Penting

Ini urutan minimal untuk memastikan fitur utama aman.

### 3.1 Upload Dokumen Grup oleh Member

UI:

1. Login sebagai Uploader.
2. Masuk ke halaman grup.
3. Upload PDF.
4. Pilih signer yang merupakan member grup.

API alternatif:

```http
POST /api/groups/:groupId/documents/upload
Authorization: Bearer <uploader-token>
Form Data:
  file: <pdf>
  title: Dokumen Manual Test
  signerUserIds: ["<signer-user-id>"]
```

Expected:

- Upload berhasil.
- Dokumen muncul di list grup.
- Status dokumen `pending`.
- Signer request dibuat.

DB check:

```sql
select id, title, status, group_id, user_id
from documents
where title = 'Dokumen Manual Test'
order by created_at desc
limit 1;
```

### 3.2 Signer Menandatangani Dokumen

UI:

1. Login sebagai Signer.
2. Buka dokumen grup yang ditugaskan.
3. Tambahkan tanda tangan.
4. Submit tanda tangan final.

Expected:

- Status signer berubah menjadi `SIGNED`.
- Dokumen siap difinalisasi jika semua signer sudah tanda tangan.

DB check:

```sql
select document_id, user_id, status, signature_group_id
from group_document_signers
where document_id = '<document-id>';
```

### 3.3 Finalize Dokumen Grup

UI:

1. Login sebagai Uploader atau Admin Grup.
2. Klik finalize dokumen.
3. Pastikan frontend menerima job dan melakukan polling.

API alternatif:

```http
POST /api/groups/:groupId/documents/:documentId/finalize
Authorization: Bearer <uploader-or-admin-token>
Idempotency-Key: manual-finalize-001

{
  "auditTrailMode": "embedded"
}
```

Expected response:

```json
{
  "status": "success",
  "data": {
    "jobId": "<job-id>",
    "status": "queued",
    "reused": false,
    "mode": "job"
  }
}
```

DB expected setelah submit:

```sql
select id, status
from documents
where id = '<document-id>';
```

Expected:

```text
status = finalizing
```

Cek job:

```sql
select id, type, status, document_id, group_id, idempotency_key
from signing_jobs
where id = '<job-id>';
```

Expected:

```text
type = group_finalize
status = queued atau processing
```

### 3.4 Worker Selesai

Tunggu worker memproses job.

Cek status job via API:

```http
GET /api/signing-jobs/:jobId
Authorization: Bearer <uploader-or-admin-token>
```

Expected:

- Job berubah menjadi `completed`.
- Dokumen berubah menjadi `completed`.
- `signedFileUrl` terisi.
- `currentVersionId` menunjuk final version.

DB check:

```sql
select id, status, current_version_id, signed_file_url
from documents
where id = '<document-id>';
```

```sql
select id, document_id, url, signed_file_hash, audit_trail_url
from document_versions
where document_id = '<document-id>'
order by created_at desc;
```

## 4. Negative Test Authorization

### 4.1 Non-Member Tidak Bisa Upload

Login sebagai Non-Member, lalu upload ke grup.

Expected:

- Response `403`.
- Dokumen tidak muncul di grup.
- Tidak ada row dokumen baru untuk user tersebut di grup.

### 4.2 Signer Biasa Tidak Bisa Update Signer

API:

```http
PUT /api/groups/:groupId/documents/:documentId/signers
Authorization: Bearer <signer-token>

{
  "signerUserIds": []
}
```

Expected:

- Response `403`.
- Signer list tidak berubah.

### 4.3 Signer Biasa Tidak Bisa Unassign

API:

```http
DELETE /api/groups/:groupId/documents/:documentId
Authorization: Bearer <signer-token>
```

Expected:

- Response `403`.
- `group_id` dokumen tetap sama.

### 4.4 Signer Biasa Tidak Bisa Finalize

API:

```http
POST /api/groups/:groupId/documents/:documentId/finalize
Authorization: Bearer <signer-token>
Idempotency-Key: signer-cannot-finalize-001

{
  "auditTrailMode": "embedded"
}
```

Expected:

- Response `403`.
- Job tidak dibuat.
- Status dokumen tidak berubah.

## 5. Manual Test Workflow Atomik

### 5.1 Assign Dokumen Personal ke Grup

UI:

1. Login sebagai owner dokumen personal.
2. Pilih dokumen personal status `draft`.
3. Assign ke grup.
4. Tambahkan signer valid.

API:

```http
PUT /api/groups/:groupId/documents
Authorization: Bearer <owner-token>

{
  "documentId": "<document-id>",
  "signerUserIds": ["<signer-user-id>"]
}
```

Expected:

- `documents.group_id` menjadi group target.
- Status menjadi `pending`.
- Signer dibuat.
- Jika signer bukan member grup, request ditolak dan dokumen tidak pindah.

### 5.2 Unassign Dokumen dari Grup

API:

```http
DELETE /api/groups/:groupId/documents/:documentId
Authorization: Bearer <uploader-or-admin-token>
```

Expected:

- `documents.group_id` menjadi `null`.
- Status menjadi `draft`.
- Signer grup untuk dokumen tersebut terhapus.

Negative:

1. Buat salah satu signer sudah `SIGNED`.
2. Coba unassign.

Expected:

- Request ditolak.
- `group_id` tetap.
- Signer tetap ada.

### 5.3 Update Signer

API:

```http
PUT /api/groups/:groupId/documents/:documentId/signers
Authorization: Bearer <uploader-or-admin-token>

{
  "signerUserIds": ["<signer-1>", "<signer-2>"]
}
```

Expected:

- Signer list sesuai request.
- Status `pending` jika signer tidak kosong.
- Status `draft` jika signer kosong.
- Jika menghapus signer yang sudah `SIGNED`, request ditolak.

## 6. Manual Test Idempotency

### 6.1 Finalize Tanpa Idempotency-Key

API:

```http
POST /api/groups/:groupId/documents/:documentId/finalize
Authorization: Bearer <uploader-or-admin-token>

{
  "auditTrailMode": "embedded"
}
```

Expected:

- Response `400`.
- Tidak ada job baru.
- Status dokumen tetap.

### 6.2 Submit Ulang dengan Key Sama

Submit finalize dua kali dengan header sama:

```http
Idempotency-Key: manual-finalize-same-key-001
```

Expected:

- Request pertama membuat job.
- Request kedua reuse job yang sama.
- Tidak ada job duplicate untuk key tersebut.

DB check:

```sql
select id, status, idempotency_key
from signing_jobs
where document_id = '<document-id>'
  and idempotency_key = 'manual-finalize-same-key-001';
```

Expected:

- Hanya satu row.

### 6.3 Submit dengan Key Berbeda Saat Finalizing

Saat dokumen masih `finalizing`, submit ulang dengan key berbeda.

Expected:

- Request ditolak.
- Tidak ada job baru.

## 7. Manual Test Status finalizing

### 7.1 Dokumen finalizing Tidak Bisa Update Signer

Langkah:

1. Submit finalize sampai dokumen status `finalizing`.
2. Sebelum worker selesai, coba update signer.

Expected:

- Response `409` atau error conflict setara.
- Pesan menyatakan dokumen sedang proses finalisasi.
- Signer list tidak berubah.

### 7.2 Cancel Queued Job

Untuk test ini, hentikan worker dulu agar job tetap `queued`.

Langkah:

1. Stop terminal worker.
2. Submit finalize.
3. Simpan `jobId` dari response.
4. Cancel job.

API:

```http
POST /api/signing-jobs/:jobId/cancel
Authorization: Bearer <uploader-or-admin-token>
```

Expected:

- Job menjadi `cancelled`.
- Dokumen kembali dari `finalizing` ke `pending`.
- Signer bisa diedit lagi.

DB check:

```sql
select status
from documents
where id = '<document-id>';
```

Expected:

```text
status = pending
```

### 7.3 Manual Retry Failed Job

Langkah:

1. Buat job `failed`.
2. Panggil retry.

API:

```http
POST /api/signing-jobs/:jobId/retry
Authorization: Bearer <uploader-or-admin-token>
```

Expected:

- Job kembali `queued`.
- Dokumen berubah dari `pending` ke `finalizing`.
- Worker dapat memproses ulang job.

## 8. Cara Membuat Job Failed untuk Test Local

Opsi paling aman:

1. Gunakan environment local saja.
2. Submit finalize.
3. Matikan dependency signing yang dibutuhkan worker, misalnya konfigurasi P12/storage test yang memang disposable.
4. Jalankan worker sampai job berubah `failed`.

Expected setelah failed:

- `signing_jobs.status = failed`.
- `documents.status = pending`.
- Error code/message tersimpan di job.

Jangan lakukan simulasi failure ini pada database production.

## 9. Test Endpoint Legacy Alias

Endpoint legacy:

```http
POST /api/group-signatures
Authorization: Bearer <uploader-or-admin-token>
Idempotency-Key: manual-legacy-finalize-001

{
  "groupId": 1,
  "documentId": "<document-id>"
}
```

Expected:

- Tetap mengembalikan `202`.
- Response `mode: "job"`.
- Dokumen masuk `finalizing`.
- Tidak ada sync finalize.

## 10. Query Cepat untuk Verifikasi

Cek dokumen:

```sql
select id, title, status, group_id, current_version_id, signed_file_url
from documents
where id = '<document-id>';
```

Cek signer:

```sql
select document_id, user_id, status, signature_group_id
from group_document_signers
where document_id = '<document-id>';
```

Cek job:

```sql
select id, type, status, document_id, group_id, idempotency_key, attempt_count, error_code, error_message
from signing_jobs
where document_id = '<document-id>'
order by created_at desc;
```

Cek version:

```sql
select id, document_id, url, signed_file_hash, audit_trail_url, created_at
from document_versions
where document_id = '<document-id>'
order by created_at desc;
```

## 11. Manual Test Hardening Tambahan

### 11.1 Request ID / Correlation ID

Kirim request dengan header:

```http
X-Request-Id: manual-group-test-001
```

Expected:

- Response mengembalikan header `X-Request-Id: manual-group-test-001`.
- Jika response error, body error berisi `requestId`.
- Log error backend memiliki `requestId` yang sama.

Ulangi tanpa header `X-Request-Id`.

Expected:

- Backend membuat UUID baru.
- Header `X-Request-Id` tetap muncul di response.

### 11.2 Rate Limit Upload Group

Kirim request upload group berulang cepat ke:

```http
POST /api/groups/:groupId/documents/upload
```

Expected:

- Setelah melewati batas limiter, response menjadi `429`.
- Upload personal dan group sama-sama melewati `documentUploadRateLimiter`.

### 11.3 Limit Ukuran Upload

Upload file PDF lebih dari 10 MB ke group document.

Expected:

- Response `400`.
- Pesan menyebut batas maksimum 10 MB.

Upload file package lebih dari 10 MB tetapi kurang dari 50 MB pada flow package.

Expected:

- Flow package masih menerima file selama tidak melewati 50 MB.

### 11.4 Endpoint Detail Dokumen Group Ringan

API:

```http
GET /api/groups/:groupId/documents/:documentId
Authorization: Bearer <member-token>
```

Expected:

- Response `200`.
- Response hanya berisi detail satu dokumen, bukan semua `members` dan semua `documents` dari grup.
- Non-member mendapat `403`.

### 11.5 Cache Invalidation Group Document

Langkah:

1. Buka halaman detail group di dua browser berbeda.
2. Upload atau restore dokumen group dari browser pertama.
3. Refresh atau trigger refetch di browser kedua.

Expected:

- Summary/list dokumen berubah sesuai mutation terbaru.
- Tidak terlihat data stale lebih dari TTL pendek list dokumen.

## 12. Checklist Lulus Manual Test

Tandai manual test lulus jika:

- Non-member tidak bisa upload dokumen grup.
- Signer biasa tidak bisa unassign, update signer, atau finalize.
- Assign, unassign, dan update signer tidak meninggalkan state parsial.
- Finalize tanpa `Idempotency-Key` ditolak.
- Finalize valid mengembalikan `202` dan `mode: "job"`.
- Dokumen menjadi `finalizing` saat job aktif.
- Update signer ditolak saat dokumen `finalizing`.
- Cancel queued job mengembalikan dokumen ke `pending`.
- Failed job mengembalikan dokumen ke `pending`.
- Retry failed job mengubah dokumen ke `finalizing`.
- Worker sukses mengubah dokumen ke `completed`.
- Final version, `signedFileUrl`, `signedFileHash`, dan `accessCode` tersimpan.
- Endpoint legacy `/api/group-signatures` tetap job-only.
- Response error mengandung `requestId` dan header `X-Request-Id`.
- Endpoint detail dokumen group ringan tidak memuat payload detail group penuh.
