# Group Document Maintainability Refactor Plan

Branch implementasi:

```text
fix/group-document-maintainability
```

Dokumen ini mencatat rencana refactor jangka panjang untuk area group document.
Fokus utama adalah keamanan write-access, konsistensi transaksi, pemisahan
tanggung jawab use case, dan finalisasi dokumen grup melalui signing job queue.

## Keputusan Utama

- Upload dokumen grup boleh dilakukan oleh setiap member yang terdaftar.
- Unassign, ubah signer, delete, restore, dan finalize hanya boleh dilakukan
  uploader dokumen atau `admin_group`.
- Finalisasi grup baru selalu memakai signing job queue.
- Tambahkan status dokumen `finalizing`.
- Kedua endpoint finalize tetap tersedia sementara untuk kompatibilitas.
- Transactional outbox dicatat sebagai fase lanjutan, bukan dikerjakan pada
  branch ini.

## Masalah Saat Ini

### 1. Write-Access Masih Memakai Read Guard

`GroupDocumentUseCases` masih memakai `DocumentAccessGuard.verifyAccess()` untuk
beberapa operasi write. Guard tersebut dirancang untuk akses baca dan juga
mengizinkan signer. Akibatnya, signer biasa berpotensi lolos ke operasi workflow
yang seharusnya hanya boleh dilakukan uploader atau admin grup.

Operasi yang perlu dipindahkan ke write policy eksplisit:

- `unassignDocumentFromGroup`
- `updateGroupDocumentSigners`
- `finalizeGroupDocument`
- upload dokumen langsung ke grup

### 2. Assign Dokumen Dapat Meninggalkan State Parsial

Urutan saat ini:

```text
buat signer -> kirim notifikasi -> update dokumen menjadi milik grup
```

Jika update dokumen gagal, signer sudah dibuat dan notifikasi sudah terkirim,
tetapi dokumen belum masuk ke grup.

### 3. Unassign Dokumen Belum Atomik

Urutan saat ini:

```text
hapus signer -> update groupId menjadi null
```

Jika update gagal, signer hilang tetapi dokumen masih tercatat sebagai dokumen
grup.

### 4. Update Signer Baru Sebagian Atomik

Repository sudah mengganti signer pending melalui transaksi, tetapi update
status dokumen masih dilakukan terpisah. Jika update status gagal, daftar signer
dan status dokumen dapat tidak sinkron.

### 5. Finalisasi Queue Belum Mengunci Workflow

Finalisasi grup sudah mendukung signing job, tetapi belum memiliki state
`finalizing`. Selama job berjalan, perubahan signer masih mungkin dilakukan dan
worker dapat memproses snapshot tanda tangan yang sudah stale.

Worker `group_finalize` juga masih membuat `DocumentVersion` dan memperbarui
`Document` dalam dua operasi terpisah.

## Perubahan Kontrak

| Area | Perubahan |
| --- | --- |
| Status dokumen | Tambahkan `finalizing`: job finalisasi sudah dibuat dan perubahan signer dikunci. |
| Finalize baru | Selalu membutuhkan `Idempotency-Key` dan mengembalikan `202` dengan `{ jobId, status, reused, mode: "job" }`. |
| Retry dokumen selesai | Tetap boleh mengembalikan `200` dengan hasil final existing tanpa membuat job baru. |
| Feature flag | `SIGNING_JOB_ENABLED` tidak lagi menentukan mode finalisasi grup; tetap berlaku untuk personal dan package. |
| Endpoint legacy | `POST /api/group-signatures` dipertahankan sebagai alias sementara dan dibuat job-only. |
| Frontend | Polling job yang sudah ada tetap dipakai. Handler sync dipertahankan sementara selama rollout bertahap. |

## Desain Implementasi

### 1. Policy Write Terpisah

Tambahkan `GroupDocumentPolicy` agar `DocumentAccessGuard` tetap fokus pada akses
baca.

Policy wajib menangani:

- uploader harus tercatat sebagai member sebelum upload langsung ke grup;
- assign dokumen personal hanya boleh dilakukan owner dokumen yang juga member
  grup;
- unassign, update signer, delete, restore, dan finalize hanya boleh dilakukan
  uploader atau `admin_group`;
- signer biasa tidak boleh mengubah workflow;
- unassign ditolak jika sudah ada signer `SIGNED`;
- update signer ditolak ketika status `finalizing`, `completed`, atau
  `archived`.

### 2. Repository Workflow Atomik

Tambahkan repository khusus workflow dokumen grup berbasis
`prisma.$transaction`.

| Method Internal | Tanggung Jawab |
| --- | --- |
| `createGroupDocumentAtomic` | Lock grup, cek membership, quota, duplikasi hash/judul, lalu buat document, version, dan signer. |
| `assignToGroupAtomic` | Lock grup dan dokumen, cek quota serta duplikasi, update group/status, lalu buat signer. |
| `unassignFromGroupAtomic` | Lock dokumen, validasi tidak ada signer signed, hapus signer, lalu reset dokumen ke personal draft. |
| `replaceSignersAndStatusAtomic` | Lock dokumen, validasi signer removal/addition, ganti signer pending, lalu update status. |
| `finalizeGroupOutcomeAtomic` | Lock dokumen, reuse hasil existing jika ada, buat final version, update access code, dan set dokumen `completed`. |

Validasi service tetap dipakai untuk error yang cepat dan ramah. Kondisi
sensitif wajib dicek ulang di dalam transaksi untuk menutup race window.

### 3. Pecah Application Service

Pertahankan export `GroupDocumentUseCases` sebagai facade agar controller lama
tidak rusak. Delegasikan implementasi ke:

| Service | Tanggung Jawab |
| --- | --- |
| `GroupDocumentLifecycleUseCases` | create, assign, unassign, delete, restore |
| `GroupDocumentSignerUseCases` | validasi membership dan update signer |
| `GroupDocumentFinalizationUseCases` | validasi finalize, completed shortcut, enqueue job |

Notifikasi dan realtime emit dijalankan setelah commit sebagai best-effort.
Kegagalan WhatsApp atau Socket.IO tidak boleh membatalkan write utama.

### 4. Queue-Only Finalization

Saat submit finalize baru:

```text
validasi policy dan signature
transaction:
  create/reuse SigningJob
  pending -> finalizing
return 202 jobId
```

State transition job:

| Kondisi | Status Dokumen |
| --- | --- |
| Job baru queued atau processing | `finalizing` |
| Transient error dan requeue | Tetap `finalizing` |
| Permanent failure | Kembali `pending` |
| Cancel queued job | Kembali `pending` |
| Manual retry failed job | Kembali `finalizing` |
| Outcome worker sukses | `completed` |

Worker `group_finalize` wajib memakai `finalizeGroupOutcomeAtomic`. Audit log
dan cache invalidation tetap best-effort setelah commit.

### 5. Status Consumer

Tambahkan dukungan `finalizing` pada:

- Prisma enum dan migration;
- konstanta backend;
- Swagger enum;
- sorting dan statistik dashboard;
- mapping status frontend grup;
- filter dan list UI agar `finalizing` tampil sebagai proses finalisasi, bukan
  status tidak dikenal.

## Checklist Pengerjaan

| ID | Pekerjaan | Status |
| --- | --- | --- |
| GD-01 | Tambahkan dokumen rencana ini ke folder `docs` | [x] |
| GD-02 | Tambahkan enum Prisma `DocumentStatus.finalizing` dan migration | [x] |
| GD-03 | Update konstanta, Swagger, dashboard, sorting, dan mapping frontend | [x] |
| GD-04 | Tambahkan `GroupDocumentPolicy` untuk write-access eksplisit | [x] |
| GD-05 | Tambahkan test: non-member tidak boleh upload dokumen grup | [x] |
| GD-06 | Tambahkan test: signer biasa tidak boleh unassign, update signer, atau finalize | [x] |
| GD-07 | Implement `createGroupDocumentAtomic` | [x] |
| GD-08 | Implement `assignToGroupAtomic` | [x] |
| GD-09 | Implement `unassignFromGroupAtomic` | [x] |
| GD-10 | Implement `replaceSignersAndStatusAtomic` | [x] |
| GD-11 | Pindahkan notifikasi setelah commit dan bungkus best-effort | [x] |
| GD-12 | Ekstrak lifecycle, signer, dan finalization use cases | [x] |
| GD-13 | Pertahankan `GroupDocumentUseCases` sebagai facade kompatibilitas | [x] |
| GD-14 | Ubah finalize grup menjadi queue-only | [x] |
| GD-15 | Wajibkan `Idempotency-Key` pada kedua endpoint finalize grup | [x] |
| GD-16 | Tandai `POST /api/group-signatures` sebagai alias legacy | [x] |
| GD-17 | Implement transisi `pending -> finalizing` saat enqueue | [x] |
| GD-18 | Reset `finalizing -> pending` saat cancel atau permanent failure | [x] |
| GD-19 | Implement `finalizeGroupOutcomeAtomic` pada worker | [x] |
| GD-20 | Update wiring API server dan signing job runner | [x] |
| GD-21 | Verifikasi frontend polling dan modal job pada dua halaman grup | [ ] |
| GD-22 | Jalankan lint, targeted test, dan regression test | [ ] |
| GD-23 | Update checklist serta catat hasil verifikasi akhir | [ ] |

## Root Cause Progress Tracker

Tracker ini dipakai untuk memastikan setiap pekerjaan benar-benar menutup akar
masalah yang ditemukan pada implementasi saat ini, bukan hanya menyelesaikan
sub-task secara terpisah.

| Root Cause | Target Fix | Related Tasks | Status | Verification |
| --- | --- | --- | --- | --- |
| Write workflow masih memakai read-oriented guard | Tambahkan `GroupDocumentPolicy` dan ganti pemakaian `_verifyAccess` pada operasi write | GD-04, GD-05, GD-06 | [x] | Signer biasa tidak bisa unassign, update signer, finalize, delete, atau restore |
| Upload dokumen grup belum memvalidasi uploader sebagai member | Policy upload wajib mengecek uploader tercatat sebagai member aktif sebelum file diproses | GD-04, GD-05, GD-07 | [x] | Non-member upload ke grup mendapat `403` dan file tidak tertinggal |
| Assign dokumen dapat meninggalkan signer/notifikasi orphan | Implement `assignToGroupAtomic` dan pindahkan notifikasi setelah commit | GD-08, GD-11 | [x] | Simulasi update dokumen gagal menghasilkan rollback tanpa signer orphan |
| Unassign belum atomik dan belum melindungi signer `SIGNED` | Implement `unassignFromGroupAtomic` dengan validasi signer `SIGNED` di dalam transaksi | GD-09 | [x] | Unassign setelah signer `SIGNED` ditolak dan state dokumen/signer tetap utuh |
| Update signer dan status dokumen tidak atomik | Implement `replaceSignersAndStatusAtomic` agar signer dan status rollback bersama | GD-10 | [x] | Kegagalan update status tidak meninggalkan daftar signer baru |
| Notifikasi/realtime masih bercampur dengan write utama | Jalankan notifikasi dan realtime emit setelah commit sebagai best-effort | GD-11 | [x] | Unit test memastikan kegagalan WhatsApp atau Socket.IO tidak membatalkan write utama |
| Finalisasi grup belum mengunci workflow | Tambahkan status `finalizing`, queue-only finalize, dan transisi `pending -> finalizing` saat enqueue | GD-02, GD-14, GD-17 | [x] | Unit test memastikan finalize tetap job-only meski caller mengirim `signingMode: "sync"`; policy menolak edit signer saat `finalizing` |
| Job failure/cancel belum mengembalikan dokumen dari `finalizing` | Reset `finalizing -> pending` pada cancel, permanent failure, dan retry manual sesuai state job | GD-18 | [x] | `PrismaSigningJobRepository` mengikat `markFailed`, `cancelQueued`, dan `manualRetry` dalam transaksi job + dokumen |
| Worker `group_finalize` belum menyimpan outcome secara atomik | Implement `finalizeGroupOutcomeAtomic` untuk final version, access code, dan status `completed` | GD-19 | [x] | Unit test memastikan worker memakai `finalizeGroupOutcomeAtomic` dan tidak menulis version/document/accessCode terpisah |

Catatan GD-12/GD-13: `GroupDocumentUseCases` sekarang menjadi facade kompatibel
yang menyimpan shared context/dependency, lalu mendelegasikan lifecycle,
signer, dan finalization workflow ke modul use case terpisah. Shared context
dipertahankan agar controller lama dan test yang memutasi dependency setelah
constructor tetap bekerja.

## Implementation Order

1. Tambahkan status `finalizing`, migration, konstanta, Swagger, dashboard, dan
   mapping frontend.
2. Tambahkan `GroupDocumentPolicy` beserta test authorization untuk non-member,
   signer biasa, uploader, dan `admin_group`.
3. Implement repository workflow atomik untuk create, assign, unassign, dan
   update signer.
4. Pindahkan notifikasi serta realtime emit agar berjalan setelah commit sebagai
   best-effort.
5. Ubah finalisasi grup menjadi queue-only dan wajib `Idempotency-Key` pada
   kedua endpoint finalize.
6. Implement transisi job yang memakai status `finalizing`, termasuk reset ke
   `pending` saat cancel atau permanent failure.
7. Update worker `group_finalize` agar memakai `finalizeGroupOutcomeAtomic`.
8. Pecah application service menjadi lifecycle, signer, dan finalization use
   case, lalu pertahankan `GroupDocumentUseCases` sebagai facade.
9. Jalankan lint, targeted test, regression test, dan update checklist akhir.

## Test Plan

| Skenario | Expected Result |
| --- | --- |
| Non-member upload ke grup | `403`, file belum di-upload |
| Signer biasa mencoba update workflow | `403` |
| Assign gagal setelah signer disiapkan | Seluruh transaksi rollback, tidak ada signer orphan |
| Unassign gagal saat update dokumen | Signer tetap utuh |
| Unassign setelah ada signer `SIGNED` | `400`, audit relation tetap utuh |
| Update signer gagal saat update status | Daftar signer dan status rollback bersama |
| Finalize tanpa `Idempotency-Key` | `400` pada kedua endpoint |
| Finalize baru | `202`, dokumen menjadi `finalizing` |
| Submit finalize ganda dengan key sama | Reuse job existing |
| Submit finalize dengan key berbeda saat `finalizing` | `409` |
| Edit signer saat `finalizing` | `409` atau `400` dengan pesan eksplisit |
| Worker transient error | Job requeue, dokumen tetap `finalizing` |
| Worker permanent error | Job failed, dokumen kembali `pending` |
| Cancel queued job | Job cancelled, dokumen kembali `pending` |
| Worker sukses | Version final dan status `completed` tersimpan atomik |
| Worker retry setelah commit outcome | Reuse version final, tidak membuat version ganda |
| WhatsApp atau socket gagal | Write utama tetap sukses |

Perintah verifikasi backend:

```powershell
npm run lint
npm test -- --runInBand
```

Perintah verifikasi frontend:

```powershell
npm run lint
npm run build
```

## Rollout

1. Jalankan migration enum `finalizing`.
2. Deploy worker yang memahami state baru.
3. Deploy backend queue-only.
4. Verifikasi kedua halaman frontend grup dapat polling hingga selesai.
5. Pantau job `queued`, `processing`, `failed`, dan dokumen yang tertahan pada
   `finalizing`.
6. Hapus endpoint legacy dan handler sync frontend pada branch lanjutan setelah
   rollout stabil.

## Fase Lanjutan

Transactional outbox tidak masuk branch ini. Buat follow-up terpisah untuk:

| ID | Pekerjaan | Status |
| --- | --- | --- |
| OUTBOX-01 | Tambahkan model `OutboxEvent` | [ ] |
| OUTBOX-02 | Simpan event notifikasi dalam transaksi workflow | [ ] |
| OUTBOX-03 | Tambahkan worker retry dan dead-letter handling | [ ] |
| OUTBOX-04 | Tambahkan observability delivery failure | [ ] |

## Acceptance Criteria

- Tidak ada write workflow grup yang memakai read-oriented `verifyAccess`.
- Tidak ada state parsial pada create, assign, unassign, update signer, atau
  worker finalize.
- Finalisasi grup baru hanya berjalan melalui queue.
- Dokumen terkunci dalam status `finalizing` selama job aktif.
- Frontend tetap kompatibel selama rollout.
- Lint dan test relevan lulus.
