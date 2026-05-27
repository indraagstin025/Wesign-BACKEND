# Signing Worker Manual Test Guide

## Summary

Panduan ini dipakai setelah Phase 6 dari `pdf-signing-worker-queue-implementation.md` selesai.

Tujuan manual test:

- memastikan async signing job berjalan untuk Personal, Group/MultiSign, dan Package,
- memastikan frontend bisa restore job setelah refresh/network drop,
- memastikan retry/cancel/job timeout aman,
- memastikan final PDF tetap punya signed file URL, signed hash, access code, dan audit trail URL,
- memastikan memory API process lebih stabil karena heavy PDF signing dipindahkan ke worker.

Panduan ini bisa dipakai untuk local, staging, atau production smoke test. Untuk production, gunakan dokumen test kecil dan akun test.

---

## Test Scope

Flow yang wajib dites:

| Area | Wajib |
| --- | --- |
| Personal signing async | Ya |
| Group/MultiSign finalization async | Ya |
| Package signing async | Ya |
| Frontend restore job setelah refresh | Ya |
| Network drop setelah enqueue | Ya |
| Worker stopped/queued behavior | Ya |
| Worker crash/reclaim behavior | Ya, staging/local |
| Manual retry failed job | Ya |
| Cancel queued job | Ya, minimal API-level |
| Audit trail embedded/separate | Ya |
| Memory API vs worker | Ya |

Flow yang tidak wajib dites di awal:

- cancel job saat status `processing`,
- multiple worker instance lebih dari 1,
- load test besar,
- document audit event model baru.

---

## Pre-Test Checklist

### Backend

Pastikan branch backend sudah berisi Phase 1 sampai Phase 6.

Environment minimal:

```env
SIGNING_JOB_ENABLED=true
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

Local command:

```powershell
cd Backend-DigiSign
npm run prisma:generate
npm run dev
```

Terminal worker:

```powershell
cd Backend-DigiSign
npm run worker:signing
```

Catatan:

- API server dan worker harus memakai database yang sama.
- Worker harus punya env storage, P12/cert, database, dan Redis yang sama dengan API server.
- Jika worker tidak jalan, job akan tetap `queued`.

### Frontend

Pastikan branch frontend sudah berisi Phase 5 async signing flow.

Command:

```powershell
cd WeSign_Frontend-version2
npm run dev
```

Pastikan frontend mengarah ke backend yang sama dengan worker.

### Database Inspection

Gunakan Prisma Studio, Supabase dashboard, atau query SQL.

Query yang berguna:

```sql
SELECT id, type, status, progress, attempt_count, locked_at, locked_by,
       error_code, created_at, started_at, completed_at, failed_at
FROM signing_jobs
ORDER BY created_at DESC
LIMIT 20;
```

```sql
SELECT id, document_id, hash, signed_file_hash, audit_trail_url, created_at
FROM document_versions
ORDER BY created_at DESC
LIMIT 20;
```

```sql
SELECT id, status, current_version_id, signed_file_url, updated_at
FROM documents
ORDER BY updated_at DESC
LIMIT 20;
```

---

## Expected Job Lifecycle

Normal path:

```text
Frontend submit signing
  -> API returns 202 { mode: "job", jobId, status: "queued" }
  -> Frontend shows modal queued
  -> Worker claims job
  -> status processing, progress updates
  -> Worker signs PDF
  -> Worker uploads signed PDF and audit trail
  -> Outcome handler creates DocumentVersion
  -> status completed
  -> Frontend refetches document/package/group data
```

Expected `signing_jobs`:

```text
queued -> processing -> completed
```

Expected final data:

- `documents.status = completed`
- `documents.current_version_id` points to final signed version
- `documents.signed_file_url` exists
- `document_versions.signed_file_hash` exists
- `document_versions.audit_trail_url` exists when mode is `separate`; embedded mode may keep this null depending flow
- `signing_jobs.result_json` contains final metadata

---

## Test Data Preparation

Prepare:

- 2 user accounts:
  - User A: owner/admin
  - User B: signer/member
- 1 PDF kecil, around 1-2 MB
- 1 PDF sedang, around 5-10 MB
- 5 PDF kecil untuk package test
- Optional: 1 PDF large for staging only

Avoid testing first run with confidential documents.

---

## Test 1 - Personal Signing Success

### Steps

1. Login sebagai User A.
2. Upload satu dokumen personal.
3. Buka halaman signing personal.
4. Tambahkan signature.
5. Pilih audit trail mode:
   - test pertama: `embedded`
   - test kedua: `separate`
6. Klik submit/final sign.
7. Amati modal signing job.
8. Tunggu sampai completed.
9. Buka/download PDF final.
10. Buka audit trail bila tersedia.

### Expected Result

- API submit mengembalikan mode job.
- Modal berubah dari queued/processing ke completed.
- Tidak ada duplicate job jika tombol submit tidak sengaja diklik ulang.
- `signing_jobs.status = completed`.
- `documents.status = completed`.
- `documents.current_version_id` berubah ke version final.
- `document_versions.signed_file_hash` terisi.
- PDF final bisa dibuka.
- QR/access code verification bisa dipakai.

### Red Flags

- Modal stuck queued padahal worker hidup.
- Job completed tetapi dokumen masih draft/pending.
- Job completed tetapi `signed_file_hash` kosong.
- PDF final tidak bisa dibuka.
- Access code tidak tersimpan ke signature.

---

## Test 2 - Personal Job Restore After Refresh

### Steps

1. Submit personal signing.
2. Saat modal masih queued/processing, refresh browser.
3. Login/session tetap aktif.
4. Buka kembali halaman dokumen/signing.

### Expected Result

- Frontend membaca active job dari session storage.
- Modal job muncul kembali.
- Polling lanjut ke job yang sama.
- Tidak membuat job baru.
- Setelah completed, data dokumen direfresh.

### Database Check

```sql
SELECT user_id, idempotency_key, COUNT(*)
FROM signing_jobs
WHERE type = 'personal'
GROUP BY user_id, idempotency_key
HAVING COUNT(*) > 1;
```

Expected: tidak ada row duplicate.

---

## Test 3 - Network Drop After Enqueue

### Steps

1. Pastikan backend dan worker hidup.
2. Submit personal signing atau group finalize.
3. Setelah modal muncul queued/processing, matikan jaringan browser:
   - Chrome DevTools -> Network -> Offline, atau
   - matikan koneksi lokal sebentar.
4. Biarkan worker tetap berjalan.
5. Tunggu 10-30 detik.
6. Aktifkan jaringan lagi.
7. Reload halaman bila perlu.

### Expected Result

- Frontend menampilkan reconnecting atau tidak langsung fail permanen.
- Worker tetap menyelesaikan job.
- Saat jaringan kembali, polling mendapatkan status completed.
- Tidak ada submit ulang yang membuat duplicate job.

### Red Flags

- Frontend menganggap job failed hanya karena polling gagal.
- User diminta submit ulang dan membuat job kedua.
- Backend sudah completed tetapi UI tetap stuck.

---

## Test 4 - Group/MultiSign Finalization Success

### Setup

1. Login sebagai User A.
2. Buat group.
3. Tambahkan User B sebagai signer/member.
4. Upload dokumen group.
5. Assign signer User B.

### Steps

1. Login sebagai User B.
2. Buka halaman group signing.
3. Tempatkan signature.
4. Submit tanda tangan.
5. Login sebagai User A/admin group.
6. Finalize dokumen group.
7. Amati modal job.
8. Tunggu completed.
9. Download final PDF.

### Expected Result

- Submit signer group berhasil dan signer status menjadi signed.
- Finalize group mengembalikan job.
- Job type `group_finalize`.
- Worker membuat final `DocumentVersion`.
- Document status menjadi completed.
- Final PDF memuat semua signature final.
- Audit trail/certificate sesuai mode.

### Database Check

```sql
SELECT id, type, status, progress, result_json
FROM signing_jobs
WHERE type = 'group_finalize'
ORDER BY created_at DESC
LIMIT 5;
```

```sql
SELECT id, status, current_version_id, signed_file_url
FROM documents
ORDER BY updated_at DESC
LIMIT 5;
```

### Red Flags

- Finalize allowed ketika masih ada pending signer.
- Job completed tetapi PDF final tidak memuat signature.
- Signer status signed tetapi `SignatureGroup` tidak linked ke `GroupDocumentSigner`.

---

## Test 5 - Package Signing 5 Documents

### Setup

1. Login sebagai User A.
2. Upload atau pilih 5 dokumen.
3. Buat package dari 5 dokumen.

### Steps

1. Buka package signing page.
2. Tempatkan signature pada masing-masing dokumen.
3. Submit package signing.
4. Amati modal job.
5. Pantau worker log.
6. Tunggu completed.
7. Buka setiap dokumen final.
8. Buka audit trail bila tersedia.

### Expected Result

- Hanya satu job package dibuat untuk satu submit package.
- Worker memproses item secara aman.
- Setiap item package menghasilkan signed version.
- Package status completed bila semua item berhasil.
- Memory API process tidak naik besar.
- Worker process boleh naik selama signing, lalu turun/stabil setelah idle.

### Database Check

```sql
SELECT id, type, status, progress, result_json, error_code
FROM signing_jobs
WHERE type = 'package'
ORDER BY created_at DESC
LIMIT 5;
```

```sql
SELECT pd.id, pd.package_id, pd.doc_version_id, pd."order"
FROM package_documents pd
ORDER BY pd.package_id DESC, pd."order" ASC
LIMIT 20;
```

### Red Flags

- Ada item yang final PDF-nya tidak terhubung ke `PackageDocument`.
- Package completed tetapi sebagian dokumen masih draft/pending.
- Memory API naik signifikan saat package signing.
- Retry package membuat file orphan dengan storage key berbeda untuk item yang sama.

---

## Test 6 - Worker Not Running

### Steps

1. Matikan terminal worker.
2. Pastikan API tetap hidup.
3. Submit personal signing.
4. Amati modal.
5. Cek database.
6. Jalankan worker lagi.

### Expected Result

- API tetap bisa enqueue job.
- Job status tetap `queued`.
- Modal menunjukkan menunggu/antri.
- Setelah worker dinyalakan, job diproses.
- Job selesai completed.

### Red Flags

- Submit gagal hanya karena worker mati.
- Job tidak pernah diproses setelah worker dinyalakan.

---

## Test 7 - Worker Crash or Kill During Processing

Gunakan local/staging. Jangan lakukan di production kecuali dengan dokumen test dan window aman.

### Recommended Local Env

Untuk mempercepat reclaim saat local:

```env
SIGNING_JOB_LOCK_TIMEOUT_MS=30000
SIGNING_JOB_HEARTBEAT_INTERVAL_MS=5000
PDF_SIGNING_THREAD_JOB_TIMEOUT_MS=120000
```

### Steps

1. Jalankan API dan worker.
2. Submit package signing atau PDF sedang agar proses cukup lama.
3. Saat job `processing`, hentikan worker terminal dengan `Ctrl+C` atau kill process.
4. Cek job tetap `processing`.
5. Tunggu sampai lock timeout.
6. Jalankan worker lagi.
7. Pastikan worker reclaim job.

### Expected Result

- Job tidak langsung marked failed hanya karena worker mati.
- Setelah lock expired, worker baru bisa claim ulang.
- Retry memakai deterministic storage key.
- Hasil akhir completed atau failed dengan error jelas.

### Red Flags

- Dua worker memproses job yang sama bersamaan.
- Job stuck processing melewati lock timeout.
- Retry menghasilkan duplicate final version yang tidak terkait benar.

---

## Test 8 - Manual Retry Failed Job

### Cara Membuat Failure Local

Pilihan aman:

- set `PDF_SIGNING_THREAD_JOB_TIMEOUT_MS=1` lalu restart worker,
- atau gunakan storage env salah di local/staging,
- atau matikan internet worker saat job sedang butuh Backblaze.

Jangan gunakan env salah di production.

### Steps

1. Buat job sampai status `failed`.
2. Pastikan frontend modal menampilkan failed.
3. Klik retry dari modal.
4. Jika UI retry belum tersedia, gunakan API retry.
5. Perbaiki penyebab error bila perlu.
6. Tunggu job completed.

### Expected Result

- Retry mengubah failed -> queued.
- `attempt_count` reset sesuai desain manual retry.
- Job diproses ulang.
- Completed result tetap idempotent.

### Red Flags

- Retry membuat job baru, bukan memakai job lama.
- Retry langsung failed tanpa diproses.
- Error code tidak jelas.

---

## Test 9 - Cancel Queued Job

UI cancel boleh ditunda, jadi minimal tes API-level.

### Steps

1. Matikan worker.
2. Submit personal signing agar job stay queued.
3. Ambil `jobId`.
4. Panggil cancel endpoint dari API client/Postman.
5. Jalankan worker lagi.

### Expected Result

- Job berubah menjadi `cancelled`.
- Worker tidak memproses job cancelled.
- Frontend tidak menunggu job tersebut lagi.

### Red Flags

- Cancel bisa dilakukan untuk job processing.
- Worker tetap memproses job cancelled.

---

## Test 10 - Idempotency Key and CORS

### Steps

1. Submit personal/package/group finalize dari frontend.
2. Buka browser Network tab.
3. Pastikan request membawa header:
   - `Idempotency-Key`, atau
   - `X-Idempotency-Key`
4. Pastikan preflight CORS sukses.

### Expected Result

- Tidak ada error:

```text
Request header field idempotency-key is not allowed by Access-Control-Allow-Headers
```

- Backend menerima idempotency key.
- Submit ulang payload yang sama tidak membuat duplicate job.

### Red Flags

- CORS block idempotency header.
- Endpoint signing menerima submit tanpa idempotency key saat `SIGNING_JOB_ENABLED=true`.
- Refresh/retry membuat duplicate job.

---

## Test 11 - Audit Trail Mode

Jalankan untuk Personal, Group, dan Package.

### Embedded Mode

Expected:

- Final PDF punya halaman/sertifikat audit trail embedded.
- `DocumentVersion.auditTrailUrl` boleh null bila tidak membuat file separate.
- QR/access code bisa dipakai.

### Separate Mode

Expected:

- Final PDF signed tetap ada.
- Audit trail PDF terpisah ter-upload.
- `DocumentVersion.auditTrailUrl` terisi.
- Link download audit trail muncul di UI bila flow mendukung.

### None Mode

Expected:

- Signing tetap berhasil.
- Tidak ada audit trail PDF.
- Verification dasar tetap bisa berjalan jika access code/signature data tersedia sesuai desain.

---

## Test 12 - Verification After Signing

### Steps

1. Ambil final PDF dari Personal/Group/Package.
2. Scan QR atau buka verification URL.
3. Masukkan access code bila diminta.
4. Upload final PDF untuk hash verification bila fitur tersedia.
5. Upload PDF yang sudah dimodifikasi untuk invalid test.

### Expected Result

- File asli valid.
- File modifikasi invalid.
- Metadata signer tampil benar.
- Access code benar membuka verification.
- Access code salah menambah retry/lock sesuai desain.

### Red Flags

- File final sendiri dianggap invalid.
- Access code final tidak tersimpan.
- Group verification hanya menampilkan satu signer padahal multisign.

---

## Test 13 - Memory Observation

### Local

Amati:

- API process memory,
- worker process memory,
- log `[MEMORY] package.sign.*`,
- log `[MEMORY] pdf.sign.*`.

### Railway/VPS/Staging

Amati metrics:

- API service memory,
- worker service memory,
- queue duration,
- failed job count.

### Expected Result

- API process tidak spike besar saat package signing.
- Worker process boleh naik saat signing.
- Setelah job selesai, worker memory stabil atau turun setelah idle terminate.
- Package 5 dokumen tidak membuat API process mendekati limit.

### Red Flags

- API memory naik besar saat PDF signing.
- Worker memory naik terus tanpa stabil setelah beberapa job.
- Banyak worker timeout pada dokumen ukuran normal.

---

## Production/Staging Smoke Test Order

Urutan aman setelah deploy:

1. Deploy backend API.
2. Deploy worker service dengan commit yang sama.
3. Deploy frontend.
4. Pastikan env `SIGNING_JOB_ENABLED=true`.
5. Test worker health by submitting small personal signing.
6. Test group finalize small PDF.
7. Test package 2 dokumen kecil.
8. Baru test package 5 dokumen.
9. Pantau logs dan memory minimal 15-30 menit.

Jika ada error besar:

1. Set `SIGNING_JOB_ENABLED=false`.
2. Restart API.
3. Biarkan worker menyelesaikan job yang sudah queued bila aman, atau pause worker.
4. Investigasi `signing_jobs.error_code`.

---

## Troubleshooting

| Gejala | Kemungkinan Penyebab | Cek |
| --- | --- | --- |
| Job stuck `queued` | Worker tidak jalan / salah env DB | worker logs, `SIGNING_WORKER_ID`, DB target |
| Job stuck `processing` | Worker crash, heartbeat tidak jalan | `locked_at`, `locked_by`, worker logs |
| Failed `BACKBLAZE_DNS_ERROR` | Storage/network bermasalah | B2 env, internet, DNS |
| Failed `WORKER_TIMEOUT` | PDF terlalu besar/lambat, timeout terlalu kecil | `PDF_SIGNING_THREAD_JOB_TIMEOUT_MS` |
| CORS idempotency error | Header belum di-allow backend | CORS allow headers |
| Duplicate job | Idempotency key tidak stabil atau tidak terkirim | Network tab, `signing_jobs.idempotency_key` |
| Completed tapi UI tidak update | polling/restore/refetch bug | frontend logs, job result |
| Final PDF invalid | signing/hash/storage issue | worker logs, verificationService |
| Access code kosong | outcome handler gagal update signature | signature table, worker result |

---

## Final Acceptance Checklist

| Status | Criteria |
| --- | --- |
| Todo | Personal signing async completed |
| Todo | Personal restore after refresh works |
| Todo | Group signer submit works |
| Todo | Group finalize async completed |
| Todo | Package signing 5 documents completed |
| Todo | Network drop after enqueue does not duplicate job |
| Todo | Worker stopped leaves job queued and later processes it |
| Todo | Worker crash/reclaim works in local/staging |
| Todo | Manual retry failed job works |
| Todo | Cancel queued job works |
| Todo | Idempotency header passes CORS |
| Todo | Embedded audit trail works |
| Todo | Separate audit trail works |
| Todo | Verification valid/invalid works |
| Todo | API memory remains stable |
| Todo | Worker memory acceptable after idle |

---

## Notes

- Jangan tes crash/reclaim pertama kali di production.
- Jangan gunakan dokumen rahasia untuk smoke test.
- Jangan menaikkan `PDF_SIGNING_THREAD_POOL_SIZE` sebelum memory baseline jelas.
- Jika package signing besar sering timeout, naikkan job timeout bertahap dan pantau memory worker.
- Jika queue lama, tambah observability sebelum menambah worker concurrency.
