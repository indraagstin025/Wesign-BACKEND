# Retry Policy

Tanggal: 2026-05-25
Status: Stabil
Bagian dari: [`network-idempotent-finalization-plan.md`](./network-idempotent-finalization-plan.md) Phase 4.

Dokumen ini meringkas aturan retry yang dipakai di backend dan frontend
WeSign agar request gagal karena network/timeout tidak menyebabkan duplicate
record, gagal palsu, atau konflik state.

## TL;DR

- GET aman di-retry.
- PATCH posisi tanda tangan boleh di-retry / coalesce.
- POST finalisasi, signing, upload, create paket TIDAK boleh auto-retry tanpa
  idempotency.
- Notifikasi (WhatsApp, email) selalu best-effort dan tidak menggagalkan
  operasi utama.

## Klasifikasi Operasi

| Tipe Operasi | Idempotent by Nature | Auto Retry Frontend | Auto Retry Backend Worker | Strategi |
| --- | --- | --- | --- | --- |
| GET / read-only | Ya | Ya, terbatas | Ya | Exponential backoff, batas 3-5x |
| PATCH posisi signature | Set value | Ya, terbatas/coalesce | N/A | Coalesce ke debounce save |
| POST upload dokumen / paket | Tidak | Tidak tanpa idempotency | N/A | Pakai header `Idempotency-Key` |
| POST signing personal/grup/paket | Tidak | Tidak | N/A | Idempotent guard di backend (cek status `completed`) + verify-after-network-error di frontend |
| POST finalisasi grup | Tidak | Tidak | N/A | Sama dengan signing |
| Notifikasi WhatsApp | Tidak | Tidak | Ya, best-effort | Timeout pendek + log |
| Notifikasi email | Tidak | Tidak | Ya, best-effort | Timeout pendek + log |
| Cache invalidate | Idempotent | Tidak | Tidak | Best-effort (tidak boleh menggagalkan write utama) |
| Socket emit realtime | Idempotent dari sisi viewer | Tidak | Tidak | Best-effort |

## Detail Per Endpoint

### GET (List, Detail)

- Aman retry — backend tidak mutasi state.
- Batas otomatis 3 retry dengan exponential backoff (250 ms / 500 ms / 1 s).
- Pakai cache (Redis) untuk endpoint read-heavy supaya retry storm tidak
  membebani DB.

### PATCH posisi signature (drag and drop draft)

- Operasi "set value" (positionX, positionY, width, height) — relatif
  idempotent dengan last-write-wins.
- Frontend pakai `useDraggableSignatureGroup` yang sudah debounce dan
  coalesce request supaya saat user terus drag tidak ada N requests pending.
- Bila request terakhir gagal, retry sekali. Jika tetap gagal, simpan dirty
  state lokal lalu reschedule pada interaksi berikut.

### POST upload dokumen, dokumen grup, paket multi-upload

- TIDAK boleh auto-retry karena bisa membuat dokumen/file ganda.
- Frontend kirim header `Idempotency-Key: <uuid>` per attempt.
- Backend `runIdempotentRequest` di [`src/lib/idempotency.js`](../src/lib/idempotency.js)
  - Replay yang sama (key + fingerprint sama) return result existing.
  - Replay dengan fingerprint berbeda return `409 Conflict`.
  - Saat in-flight (lock), return `409 "sedang diproses"`.

### POST signing personal / grup / paket dan finalisasi grup

- TIDAK boleh auto-retry — bisa generate PDF / version ganda.
- Backend punya idempotent guard:
  - `signatureService.addPersonalSignature` mengembalikan existing final saat
    `document.status === "completed"`.
  - `groupDocumentUseCases.finalizeGroupDocument` mengembalikan existing
    final saat dokumen sudah `completed`.
  - `packageUseCases.signPackage` mengembalikan existing saat package sudah
    `completed`.
  - `groupSignatureService.signDocument` mengembalikan existing final saat
    signer sudah `SIGNED`.
- Frontend lakukan verify-after-network-error: bila request error karena
  network/timeout, fetch ulang detail dokumen/paket/grup dan cek status
  sebelum tampilkan modal gagal.

### Notifikasi WhatsApp dan Email

- Best-effort. Menggunakan `Promise.allSettled` agar gagal salah satu admin /
  signer tidak menggagalkan flow utama.
- Timeout sudah dipasang di service email/WhatsApp.
- Bila gagal, log ke winston level warn dan lanjut.

### Cache invalidate dan Socket emit

- Selalu best-effort. Jangan throw ke caller.
- `cache.js` sudah membungkus operasi dengan try/catch + fallback no-op.
- `RealtimeEmitter.emitToGroup` membungkus emit dalam try/catch.

## Frontend Behavior pada Network Error

1. Catch error dengan `axios.isAxiosError(err)` dan periksa
   `code === "ECONNABORTED"` atau `!err.response` (network).
2. Untuk operasi non-idempotent yang sudah punya idempotent guard di
   backend, jalankan verify-after-network-error:
   - Group finalize → fetch ulang group detail.
   - Personal signing → fetch ulang document detail.
   - Package signing → fetch ulang package detail.
   - Group signer submit → fetch ulang group detail dan periksa signer.
3. Jika status backend menunjukkan operasi sudah selesai, tampilkan sukses
   dan tulis structured log recovery di frontend.
4. Jika belum selesai, tampilkan modal "status belum terkonfirmasi" — bukan
   modal gagal permanen.

## Kapan Boleh Retry Otomatis

| Boleh | Tidak Boleh |
| --- | --- |
| GET endpoint | POST signing/finalize/upload tanpa Idempotency-Key |
| PATCH posisi signature dengan coalesce | DELETE dokumen / paket |
| Notifikasi best-effort dengan batas | Mass mutate (kick member, transfer admin) |

## Observability

Backend menambah metric counter via `src/lib/networkReliabilityMetrics.js`:

- `group_finalize.already_completed`
- `personal_sign.already_completed`
- `package_sign.already_completed`
- `group_sign.already_signed`
- `idempotency.replay`
- `idempotency.conflict`
- `idempotency.in_flight`

Snapshot bisa dibaca lewat `metrics.snapshot()` untuk endpoint debug
internal atau dipasang ke APM (Datadog/Prometheus) di iterasi berikutnya.

## Referensi

- [`docs/network-idempotent-finalization-plan.md`](./network-idempotent-finalization-plan.md)
- [`docs/qa-network-runbook.md`](./qa-network-runbook.md)
- [`src/lib/idempotency.js`](../src/lib/idempotency.js)
- [`src/lib/networkReliabilityMetrics.js`](../src/lib/networkReliabilityMetrics.js)
