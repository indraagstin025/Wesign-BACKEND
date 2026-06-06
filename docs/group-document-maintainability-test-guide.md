# Group Document Maintainability Test Guide

Dokumen ini menjelaskan cara menguji perubahan group document maintainability,
terutama policy write-access, transaksi workflow, status `finalizing`, dan
finalisasi grup melalui signing job queue.

## Prasyarat

- `.env` backend sudah mengarah ke database local, bukan Supabase production.
- PostgreSQL local berjalan.
- Dependency backend dan frontend sudah terinstall.
- Migration `finalizing` sudah ter-apply ke database local.

Validasi database local:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\Backend-DigiSign"
npx prisma migrate status
```

Expected:

```text
Database schema is up to date!
```

Jika belum up to date:

```powershell
npx prisma migrate dev
npx prisma generate
```

## Automated Test Backend

Jalankan lint:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\Backend-DigiSign"
npm run lint
```

Jalankan targeted test untuk area group document dan signing job:

```powershell
npm test -- --runInBand __test__/services/groupDocumentService.test.js __test__/services/idempotentFinalizationGuards.test.js __test__/services/signingJobService.test.js __test__/workers/signingOutcomeHandlers.test.js
```

Expected:

```text
Test Suites: 4 passed
Tests: 67 passed
```

Jalankan regression test lebih luas bila waktu cukup:

```powershell
npm test -- --runInBand
```

## Automated Test Frontend

Build frontend:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\WeSign_Frontend-version2"
npm run build
```

Lint frontend:

```powershell
npm run lint
```

Catatan: pada kondisi terakhir, full frontend lint masih memiliki beberapa
issue lama di file lain. Untuk perubahan `finalizing`, minimal pastikan file
yang disentuh lulus lint:

```powershell
npx eslint src/features/documents/constants/documentStatus.js src/features/groups/constants/groupDocumentStatus.js src/features/groups/hooks/useGroupSignatureActions.js
```

## Manual Test Setup

Jalankan backend API:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\Backend-DigiSign"
npm run dev
```

Jalankan worker signing di terminal terpisah:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\Backend-DigiSign"
npm run worker:signing
```

Jalankan frontend:

```powershell
cd "C:\Users\Indra\Documents\Documents\Proyek 3 Final\WeSign_Frontend-version2"
npm run dev
```

Pastikan ada user/grup berikut untuk skenario manual:

- `admin_group` atau uploader dokumen.
- member biasa yang bukan uploader.
- signer yang masuk sebagai member grup.
- non-member untuk negative test upload.

## Manual Test Checklist

### 1. Non-Member Tidak Bisa Upload Dokumen Grup

Langkah:

1. Login sebagai user yang bukan member grup.
2. Coba upload dokumen ke grup.

Expected:

- Response `403`.
- File tidak tersimpan sebagai dokumen grup.
- Tidak ada signer/request orphan.

### 2. Member Bisa Upload Dokumen Grup

Langkah:

1. Login sebagai member grup.
2. Upload PDF ke grup dengan signer valid.

Expected:

- Upload berhasil.
- Dokumen masuk ke grup.
- Status `pending` jika ada signer, atau `draft` jika signer kosong.
- Signer menerima request.

### 3. Signer Biasa Tidak Bisa Mengubah Workflow

Langkah:

1. Login sebagai signer biasa.
2. Coba update signer list.
3. Coba unassign dokumen dari grup.
4. Coba finalize dokumen.

Expected:

- Semua operasi ditolak `403`.
- State dokumen dan signer tidak berubah.

### 4. Assign Dokumen Personal ke Grup

Langkah:

1. Login sebagai owner dokumen personal.
2. Assign dokumen `draft` ke grup dengan signer valid.

Expected:

- Dokumen pindah ke grup.
- Status menjadi `pending` jika signer ada.
- Tidak ada signer orphan jika assign gagal.

### 5. Unassign Dokumen dari Grup

Langkah:

1. Login sebagai uploader atau `admin_group`.
2. Unassign dokumen yang belum punya signer `SIGNED`.

Expected:

- Dokumen kembali menjadi personal draft.
- Signer grup terhapus.
- Version scope ikut kembali ke personal.

Negative case:

1. Buat satu signer sudah `SIGNED`.
2. Coba unassign.

Expected:

- Request ditolak.
- Dokumen dan signer tetap utuh.

### 6. Update Signer

Langkah:

1. Login sebagai uploader atau `admin_group`.
2. Tambah signer baru yang merupakan member grup.
3. Hapus signer yang masih `PENDING`.

Expected:

- Signer list berubah.
- Status dokumen sinkron: `pending` jika ada signer, `draft` jika kosong.
- Signer baru menerima notifikasi best-effort.

Negative case:

1. Coba hapus signer yang sudah `SIGNED`.

Expected:

- Request ditolak.
- Signer list dan status dokumen tidak berubah.

### 7. Finalize Membutuhkan Idempotency-Key

Endpoint utama:

```text
POST /api/groups/:groupId/documents/:documentId/finalize
```

Endpoint legacy alias:

```text
POST /api/group-signatures
```

Langkah:

1. Submit finalize tanpa header `Idempotency-Key`.

Expected:

- Response `400`.
- Job tidak dibuat.
- Status dokumen tidak berubah.

### 8. Finalize Baru Menjadi Queue-Only

Langkah:

1. Pastikan semua signer sudah `SIGNED`.
2. Submit finalize dengan header `Idempotency-Key`.

Expected response:

```json
{
  "status": "success",
  "data": {
    "jobId": "...",
    "status": "queued",
    "reused": false,
    "mode": "job"
  }
}
```

Expected database:

- Row `signing_jobs` dibuat dengan `type = group_finalize`.
- Dokumen berubah dari `pending` ke `finalizing`.
- Tidak ada synchronous PDF burn dari request path.

### 9. Submit Finalize Ganda

Langkah:

1. Submit finalize dengan `Idempotency-Key: key-a`.
2. Submit ulang payload sama dengan key yang sama.

Expected:

- Job existing dipakai ulang.
- Response berisi `reused: true`.
- Tidak ada job ganda.

Negative case:

1. Saat dokumen masih `finalizing`, submit dengan key berbeda.

Expected:

- Request ditolak karena dokumen sedang finalisasi.

### 10. Dokumen `finalizing` Tidak Bisa Diedit

Langkah:

1. Saat job finalize masih `queued` atau `processing`, coba update signer.

Expected:

- Request ditolak `409` atau error workflow setara.
- Pesan menjelaskan dokumen sedang proses finalisasi.

### 11. Worker Sukses

Langkah:

1. Pastikan worker signing berjalan.
2. Submit finalize.
3. Tunggu job selesai.

Expected:

- Job berubah menjadi `completed`.
- Dokumen berubah menjadi `completed`.
- `currentVersionId` menunjuk final version baru.
- `signedFileUrl` terisi.
- `accessCode` tersimpan pada signature group final.
- Frontend polling melihat proses selesai.

### 12. Cancel Queued Job

Langkah:

1. Submit finalize dan tahan worker agar job masih `queued`.
2. Cancel job melalui endpoint/admin tool yang tersedia.

Expected:

- Job menjadi `cancelled`.
- Dokumen kembali dari `finalizing` ke `pending`.
- Signer list bisa diedit lagi oleh uploader/admin.

### 13. Permanent Failure

Langkah:

1. Paksa worker gagal permanent, misalnya payload signature invalid pada environment test.
2. Biarkan job mencapai status `failed`.

Expected:

- Job menjadi `failed`.
- Dokumen kembali dari `finalizing` ke `pending`.
- Manual retry dapat mengubah dokumen kembali ke `finalizing`.

### 14. Retry Setelah Outcome Commit

Tujuan: memastikan worker idempotent.

Langkah:

1. Simulasikan kondisi outcome DB sudah commit tetapi `markCompleted` belum berhasil.
2. Jalankan worker retry.

Expected:

- Final version existing dipakai ulang.
- Tidak ada duplicate final `DocumentVersion`.
- Response/result job tetap menunjuk version final yang sama.

### 15. Notification dan Realtime Best-Effort

Langkah:

1. Matikan service notifikasi atau buat mock gagal.
2. Lakukan create/assign/update signer.
3. Simulasikan Socket.IO emit gagal.

Expected:

- Write utama tetap sukses.
- Error notifikasi/socket hanya tercatat sebagai warning.
- Tidak ada rollback karena delivery failure.

## Query Verifikasi Database

Contoh cek dokumen:

```sql
select id, title, status, group_id, current_version_id, signed_file_url
from documents
where id = '<document-id>';
```

Contoh cek job:

```sql
select id, type, status, document_id, group_id, idempotency_key, attempt_count
from signing_jobs
where document_id = '<document-id>'
order by created_at desc;
```

Contoh cek version final:

```sql
select id, document_id, url, signed_file_hash, audit_trail_url, created_at
from document_versions
where document_id = '<document-id>'
order by created_at desc;
```

## Definition of Done

- Backend lint lulus.
- Targeted backend test lulus.
- Migration local up to date.
- Finalize baru selalu mengembalikan `202` dan `mode: "job"`.
- Dokumen terkunci pada status `finalizing` selama job aktif.
- Cancel/permanent failure mengembalikan dokumen ke `pending`.
- Worker sukses menyimpan final version, access code, dan status `completed`
  secara atomik.
- `GroupDocumentUseCases` tetap kompatibel sebagai facade.
