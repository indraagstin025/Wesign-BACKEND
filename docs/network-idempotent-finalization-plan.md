# Network Handling and Idempotent Finalization Plan

Tanggal: 2026-05-25
Branch kerja: `fix/network-idempotent-finalization`

## Ringkasan Masalah

Pada proses finalisasi dokumen, ada kondisi ketika jaringan client terputus di tengah request. Backend bisa saja sudah berhasil membuat PDF final, upload file, membuat version baru, dan mengubah status dokumen menjadi `completed`, tetapi response sukses tidak sampai ke browser. Akibatnya frontend menampilkan modal gagal, sementara setelah reload dokumen sebenarnya sudah terfinalisasi.

Ini bukan murni bug data, tetapi masalah "ambiguous result": client tidak tahu apakah operasi di server gagal atau sudah berhasil tetapi response hilang.

## Prinsip Perbaikan

1. Jangan retry otomatis untuk operasi besar yang tidak idempotent.
2. Endpoint finalisasi/signing harus aman dipanggil ulang.
3. Jika request gagal karena network/timeout, frontend harus verifikasi status terbaru sebelum menampilkan gagal permanen.
4. Side-effect non-kritis seperti audit log, cache invalidation, socket emit, WhatsApp, dan audit trail terpisah sebaiknya best-effort bila tidak wajib untuk integritas dokumen.
5. Operasi read-only boleh retry; operasi write besar harus pakai idempotency atau return existing result.

## Target Perilaku

Saat user klik finalisasi dan jaringan putus:

1. Jika backend belum memproses finalisasi, frontend boleh menampilkan retry.
2. Jika backend sudah selesai, frontend harus menampilkan sukses setelah cek ulang status.
3. Jika user klik finalisasi lagi pada dokumen yang sudah `completed`, backend mengembalikan sukses dengan dokumen final existing, bukan generate ulang PDF.
4. Tidak boleh ada duplicate final version karena retry atau klik ulang.

## Area Kode Terkait

| Area | File | Catatan |
| --- | --- | --- |
| Group finalization backend | `src/application/group-documents/GroupDocumentUseCases.js` | Prioritas utama. Perlu idempotent guard untuk status `completed`. |
| Group finalization controller | `src/controllers/groupDocumentController.js` | Pastikan response existing final document konsisten. |
| Group finalization frontend | `WeSign_Frontend-version2/src/features/groups/hooks/useGroupSignatureActions.js` | Pada network error, cek ulang status dokumen sebelum modal gagal. |
| Group API frontend | `WeSign_Frontend-version2/src/features/groups/api/groupService.js` | `finalizeGroupDocument` timeout sudah 120 detik; perlu helper verifikasi status. |
| Personal signing backend | `src/services/signatureService.js` | Perlu pola serupa setelah group finalization stabil. |
| Package signing backend | `src/application/packages/PackageUseCases.js` | Perlu return existing bila package sudah `completed`. |
| Upload/create endpoints | `DocumentUseCases`, `GroupDocumentUseCases`, `PackageUseCases` | Kandidat idempotency key di tahap berikutnya. |

## Roadmap Empat Fase

### Fase 1 - Critical

Fase ini menangani operasi yang sudah terbukti bisa menghasilkan "gagal palsu" atau duplicate final result bila jaringan putus.

| Status | Task | Detail | File Utama |
| --- | --- | --- | --- |
| [x] | Tambahkan guard idempotent untuk group finalize | Jika dokumen sudah `completed`, return dokumen final existing tanpa generate ulang PDF. | `src/application/group-documents/GroupDocumentUseCases.js` |
| [x] | Pastikan response completed existing lengkap | Response harus tetap berisi `document`, `url`, dan `accessCode` bila tersedia. | `src/controllers/groupDocumentController.js` |
| [x] | Frontend verify-after-network-error untuk group finalize | Jika finalize error karena network/timeout, fetch ulang group detail lalu cek status dokumen. | `WeSign_Frontend-version2/src/features/groups/hooks/useGroupSignatureActions.js` |
| [x] | Ubah pesan modal ambiguous group finalize | Tampilkan "Mengecek status finalisasi" atau "Status belum terkonfirmasi", bukan langsung gagal finalisasi. | `useGroupSignatureActions.js` |
| [x] | Hindari duplicate final version | Request ulang pada dokumen completed tidak boleh create version baru. | Backend + DB check |
| [x] | Jadikan audit log di flow finalisasi best-effort | Group finalize tidak memiliki audit log blocking; tidak ada audit step yang bisa menggagalkan response setelah completed. | `GroupDocumentUseCases.finalizeGroupDocument` |
| [x] | Tambahkan test manual retry finalize | Klik finalisasi dua kali atau ulang request pada dokumen completed tidak membuat version baru. Skenario tercakup di `qa-network-runbook.md` dan unit test di `idempotentFinalizationGuards.test.js`. | Backend/manual |

### Fase 2 - High

Fase ini memperluas pola yang sama ke flow signing lain yang juga menghasilkan PDF final atau mengubah status penting.

| Status | Task | Detail | File Utama |
| --- | --- | --- | --- |
| [x] | Personal signing idempotency | Jika dokumen personal sudah `completed`, return existing final result atau mapping sebagai sukses di frontend. | `src/services/signatureService.js` |
| [x] | Personal signing verify-after-network-error | Jika sign personal network error, frontend cek status dokumen sebelum modal gagal. | `WeSign_Frontend-version2/src/features/signature/hooks/useDocumentSigner.js` |
| [x] | Package signing idempotency | Jika package sudah `completed`, return existing package result. Jika `partial_failure`, tetap gunakan retry cleanup yang sudah ada. | `src/application/packages/PackageUseCases.js` |
| [x] | Package signing verify-after-network-error | Jika sign package network error, frontend fetch ulang package/detail status. | `WeSign_Frontend-version2/src/features/packages/hooks/useSignPackage.js` |
| [x] | Group signer submit idempotency | Jika signer sudah `SIGNED` atau signature sudah `final`, return existing final signature sebagai sukses bila payload cocok. | `src/services/groupSignatureService.js` |
| [x] | Group signer submit frontend verification | Jika submit tanda tangan group network error, fetch ulang group detail dan cek signer status. | `useGroupSignatureActions.js` |
| [x] | Structured logging ambiguous result | Log saat backend/frontend mendeteksi response gagal tetapi status final sudah completed/signed. | Backend + frontend logger |

### Fase 3 - Medium

Fase ini fokus pada operasi create/upload yang bisa menghasilkan duplicate record/file bila client melakukan retry.

| Status | Task | Detail | File Utama |
| --- | --- | --- | --- |
| [x] | Rancang idempotency key umum | Header `Idempotency-Key` untuk operasi create/upload besar. Simpan hash request + result sementara. | `src/lib/idempotency.js` |
| [x] | Idempotency untuk upload dokumen personal | Retry upload dokumen yang sama tidak membuat dokumen ganda. | `DocumentUseCases.createDocument` |
| [x] | Idempotency untuk upload dokumen grup | Retry upload group document tidak membuat dokumen/file ganda. | `GroupDocumentUseCases.createGroupDocument` |
| [x] | Idempotency untuk upload package | Retry multi-upload tidak membuat paket/dokumen ganda. | `PackageUseCases.createPackageMultiUpload` |
| [x] | Idempotency atau orphan handling untuk signature asset | Jika upload storage sukses tapi DB/response gagal, retry tidak membuat asset ganda atau orphan tidak menumpuk. | `src/services/signatureAssetService.js` |
| [x] | Orphan handling foto profil | Jika upload profile picture sukses tapi DB/response gagal, cleanup atau return existing by hash. | `src/services/userService.js` |
| [x] | Email retry/timeout policy | Resend email pakai timeout dan retry terbatas seperti WhatsApp, tetap best-effort. | `src/infrastructure/email/EmailService.js` |
| [x] | Upload storage delete retry consistency | Samakan `deleteFile` Supabase dengan Backblaze agar delete missing object dianggap idempotent. | `src/repository/supabase/SupabaseFileStorage.js` |

### Fase 4 - Low

Fase ini memperkuat observability, dokumentasi, dan test otomatis setelah flow utama stabil.

| Status | Task | Detail | File Utama |
| --- | --- | --- | --- |
| [x] | Dokumentasikan retry policy per method | GET boleh retry, PATCH posisi boleh coalesce/retry terbatas, POST besar tidak retry tanpa idempotency. | `docs/retry-policy.md` |
| [x] | Tambahkan automated test group finalize | Unit untuk completed guard, retry request, dan no duplicate version. | `__test__/services/idempotentFinalizationGuards.test.js` |
| [x] | Tambahkan automated test signing/package | Test untuk personal signing, package signing, group signer submit ambiguous result. | `__test__/services/idempotentFinalizationGuards.test.js`, `__test__/services/packageService.test.js` |
| [x] | Tambahkan metrics network reliability | Count `idempotency.replay/conflict/in_flight`, `*_already_completed`, `group_sign.already_signed`. | `src/lib/networkReliabilityMetrics.js` |
| [x] | Review cache invalidation as best-effort | Audit semua call site, semua sudah dibungkus `cache.js` dan tidak rethrow. | `docs/cache-and-realtime-best-effort-review.md` |
| [x] | Review socket emit as best-effort | `RealtimeEmitter.emitToGroup` dan helper emit lokal service grup/signature dibungkus try/catch, error tidak menggagalkan caller. | `src/infrastructure/realtime/RealtimeEmitter.js`, `src/services/groupService.js`, `src/services/groupSignatureService.js` |
| [x] | Buat runbook QA jaringan buruk | Skenario offline, throttling, timeout, reload after success per flow. | `docs/qa-network-runbook.md` |

## Task Berdasarkan Status Risiko

| Risiko | Kriteria | Contoh |
| --- | --- | --- |
| Critical | Bisa membuat user melihat gagal palsu pada operasi final, atau bisa membuat duplicate final version/file penting. | Group finalization, personal signing, package signing. |
| High | Bisa membuat status signer/dokumen tidak sinkron, tetapi scope dampaknya lebih kecil dari final PDF. | Group signer submit, audit log blocking, frontend verify status. |
| Medium | Bisa membuat duplicate create/upload atau orphan file, tetapi tidak langsung merusak dokumen final. | Upload dokumen, asset tanda tangan, profile picture. |
| Low | Observability, dokumentasi, test, dan hardening tambahan. | Metrics, runbook, retry policy docs. |

## Detail Implementasi P0

### 1. Backend group finalize idempotent

Tambahkan guard di awal `finalizeGroupDocument` setelah dokumen ditemukan dan akses diverifikasi:

- Jika `document.status === DOCUMENT_STATUS.COMPLETED`:
  - jangan panggil `pdfService.generateSignedPdf`
  - jangan create version baru
  - return data final existing dari `document.currentVersion` dan `document.signedFileUrl`

Perlu dipastikan data return minimal:

```js
{
  document,
  url: document.signedFileUrl || document.currentVersion?.url,
  accessCode: existingAccessCode || null
}
```

Access code bisa diambil dari signature final yang sudah punya `accessCode`, atau dibuat nullable bila belum tersedia di query existing.

### 2. Frontend verify-after-network-error

Di `handleFinalizeDocument`, saat `catch`:

- Deteksi error network/timeout.
- Fetch ulang group detail.
- Cari document aktif berdasarkan `documentId`.
- Jika status `completed`:
  - set `iFinalized = true`
  - set document status `COMPLETED`
  - tampilkan modal sukses
- Jika masih belum completed:
  - tampilkan modal error yang lebih akurat: status finalisasi belum terkonfirmasi.

### 3. Hindari duplicate version

Skenario yang wajib lolos:

1. Request pertama sukses di backend, response hilang.
2. User reload atau klik ulang finalisasi.
3. Backend return sukses existing result.
4. Jumlah version final tidak bertambah.

## Test Plan

| Status | Test | Expected Result |
| --- | --- | --- |
| [ ] | Finalisasi normal dengan jaringan stabil | Modal sukses, dokumen `completed`, PDF final tersedia. |
| [ ] | Matikan jaringan setelah klik finalisasi | Jika backend sudah selesai, reload/fetch ulang menunjukkan `completed`. |
| [ ] | Klik finalisasi ulang pada dokumen completed | Backend return sukses existing, tidak create version baru. |
| [ ] | Timeout client saat backend selesai | Frontend cek status ulang dan menampilkan sukses bila completed. |
| [ ] | Finalisasi saat masih ada signer pending | Tetap gagal validasi bisnis, tidak dianggap network error. |
| [ ] | Finalisasi saat ada signer rejected | Tetap gagal validasi bisnis, tidak retry. |
| [ ] | Socket event finalized tidak diterima | Fetch ulang status tetap menjadi source of truth. |

## Catatan Retry Policy

| Jenis API | Retry Otomatis | Alasan |
| --- | --- | --- |
| GET/read-only | Ya, terbatas | Tidak mengubah data. |
| PATCH posisi signature | Boleh, terbatas/coalesced | Operasi "set value" relatif idempotent. |
| POST finalisasi/signing | Tidak tanpa idempotency | Bisa generate file/version ganda. |
| POST upload/create | Tidak tanpa idempotency key | Bisa membuat record/file ganda. |
| Notifikasi WhatsApp/email | Boleh best-effort retry | Tidak boleh menggagalkan aksi utama. |
| Cache invalidate | Best-effort | Cache gagal tidak boleh menggagalkan write utama. |

## Risiko Jika Tidak Diperbaiki

- User melihat modal gagal padahal dokumen sukses final.
- User mengulang finalisasi dan berpotensi membuat version final tambahan.
- Support/debug menjadi sulit karena status UI dan server terlihat tidak sinkron.
- Operasi besar seperti signing/package bisa punya bug serupa di kondisi jaringan buruk.
