# QA Runbook — Jaringan Buruk dan Ambiguous Result

Tanggal: 2026-05-25
Status: Stabil
Bagian dari: [`network-idempotent-finalization-plan.md`](./network-idempotent-finalization-plan.md) Phase 4.

Runbook ini digunakan QA untuk memvalidasi bahwa flow finalisasi, signing,
dan upload aman saat jaringan client tidak stabil. Tujuan utamanya
memastikan UI tidak menampilkan "gagal palsu" dan backend tidak menghasilkan
duplicate version atau dokumen.

## Persiapan Lingkungan

1. Browser Chrome atau Edge versi terbaru.
2. Buka DevTools → Network → ubah throttling ke salah satu profil:
   - "Offline" untuk simulasi disconnect total.
   - "Slow 3G" untuk simulasi network buruk dengan timeout request.
   - "Custom" dengan upload 50 kb/s + latency 4000 ms untuk simulasi
     timeout 120 s pada request finalize.
3. Buka tab Application → Storage untuk monitor `localStorage`/cookies.
4. Aktifkan log backend: `tail -f logs/all.log` agar bisa lihat metric
   counter dan log idempotency.

## Skenario Wajib

Setiap skenario harus dieksekusi pada flow:

- [ ] Personal signing
- [ ] Group document finalize
- [ ] Group signer submit
- [ ] Package signing
- [ ] Document upload (personal, group, package)

### Skenario 1 — Finalisasi normal

1. Login sebagai admin grup.
2. Pilih dokumen dengan semua signer sudah tanda tangan.
3. Klik "Finalisasi" tanpa throttling.

Expected:
- Modal sukses muncul, dokumen status `completed`.
- Tidak ada error di console / network.
- Backend log: `Group finalize` selesai tanpa metric `already_completed`.

### Skenario 2 — Disconnect setelah klik finalize

1. Aktifkan throttling "Slow 3G".
2. Klik "Finalisasi".
3. Saat request berjalan, ubah ke "Offline".
4. Tunggu sampai frontend menampilkan modal.
5. Aktifkan kembali jaringan.
6. Reload halaman.

Expected:
- Frontend menampilkan modal "Status belum terkonfirmasi" atau langsung
  modal sukses bila verify-after-network-error berhasil.
- Setelah reload, status dokumen `completed`.
- Backend log menambah counter `group_finalize.already_completed`.
- Tidak ada version PDF tambahan di `Version` table.

### Skenario 3 — Klik finalize dua kali pada dokumen completed

1. Pastikan dokumen sudah `completed`.
2. Buka dua tab admin grup dokumen tersebut.
3. Klik finalize di tab 1.
4. Klik finalize di tab 2.

Expected:
- Kedua request return sukses.
- Hanya ada satu version final di database.
- Backend log menambah counter `group_finalize.already_completed`.
- Modal sukses keduanya menampilkan accessCode yang sama.

### Skenario 4 — Timeout client saat backend selesai

1. Throttling "Custom" upload 50 kb/s, latency 4000 ms.
2. Klik finalize. Tunggu 60-90 detik.
3. Sambil request masih jalan, putuskan koneksi (toggle "Offline").
4. Aktifkan kembali jaringan setelah 30 detik.

Expected:
- Frontend setelah catch error langsung fetch ulang group detail.
- Bila backend sudah `completed`, modal sukses muncul.
- Bila backend belum selesai, modal "status belum terkonfirmasi".

### Skenario 5 — Finalize saat masih ada signer pending

1. Buat dokumen dengan 2 signer, hanya 1 yang tanda tangan.
2. Klik finalize.

Expected:
- Backend mengembalikan `400 BadRequest` "Masih ada N orang yang belum
  tanda tangan."
- Frontend tampilkan error pesan tersebut, BUKAN ditafsirkan sebagai
  network error.
- Tidak ada log recovery ambiguous-result.

### Skenario 6 — Finalize saat ada signer rejected

1. Buat dokumen dengan signer yang `REJECTED`.
2. Klik finalize.

Expected:
- Backend `400 BadRequest` "ada N penanda tangan yang menolak".
- Frontend tampilkan modal validasi bisnis.
- Tidak retry otomatis.

### Skenario 7 — Socket event finalized tidak diterima

1. Disable Socket.IO connection di DevTools (Network tab → block
   `socket.io` request).
2. Klik finalize normal.

Expected:
- Frontend tetap fetch ulang group detail dan mendapat status
  `completed` dari REST API.
- Tidak depend pada socket event.
- Modal sukses tetap muncul.

### Skenario 8 — Upload dokumen retry dengan jaringan disconnect

1. Pilih file PDF besar (>5 MB).
2. Throttling "Slow 3G".
3. Klik upload.
4. Saat progress bar 50%, ubah ke "Offline".
5. Aktifkan kembali, klik upload lagi dengan file yang sama.

Expected:
- Frontend menyertakan `Idempotency-Key` yang sama untuk attempt yang
  sama atau key baru untuk attempt baru.
- Backend log:
  - `idempotency.replay` bila key + fingerprint sama.
  - `idempotency.conflict` bila key sama tapi file berbeda.
- Tidak ada dokumen ganda di database.
- Frontend tampilkan dokumen sukses.

### Skenario 9 — Package signing retry pada package completed

1. Selesaikan signing satu package.
2. Pakai REST client / DevTools untuk replay request `signPackage`.

Expected:
- Backend return `200` dengan `alreadySigned: true` dan list document
  success.
- Tidak ada signature tambahan dibuat.
- Tidak ada version PDF baru.

### Skenario 10 — Group signer submit setelah signed

1. Login sebagai signer.
2. Tanda tangan dokumen sampai sukses.
3. Buka tab kedua dengan signer yang sama, ulangi submit signature.

Expected:
- Backend return `alreadySigned: true` dengan signature existing.
- Metric `group_sign.already_signed` bertambah.
- Tidak ada signature ganda.

## Validasi Database

Setelah skenario yang menguji duplicate prevention, jalankan query manual:

```sql
-- Hitung version per dokumen yang sudah completed
SELECT documentId, COUNT(*) AS version_count
FROM "Version"
WHERE documentId = '<id>'
GROUP BY documentId;

-- Hitung signature final per signer per dokumen grup
SELECT userId, documentVersionId, COUNT(*) AS sig_count
FROM "GroupSignature"
WHERE status = 'final'
GROUP BY userId, documentVersionId
HAVING COUNT(*) > 1;
```

Hasil yang aman:
- `version_count` sesuai ekspektasi (1 untuk dokumen baru completed).
- Tidak ada baris duplicate signature final per signer per version.

## Validasi Metric

Snapshot via Node REPL (development) atau endpoint debug bila tersedia:

```js
import { metrics } from "./src/lib/networkReliabilityMetrics.js";
console.log(metrics.snapshot());
```

Counter yang relevan:
- `group_finalize.already_completed`
- `personal_sign.already_completed`
- `package_sign.already_completed`
- `group_sign.already_signed`
- `idempotency.replay`, `idempotency.conflict`, `idempotency.in_flight`

## Pelaporan Bug

Bila ada skenario gagal, lampirkan ke laporan bug:
1. Nama skenario.
2. Network throttling profile yang digunakan.
3. Screenshot console + tab Network.
4. Snapshot metric backend setelah skenario.
5. Output query database di atas.
6. Versi commit backend dan frontend.

## Checklist Eksekusi QA

| Skenario | Personal | Group Final | Group Submit | Package | Upload |
| --- | --- | --- | --- | --- | --- |
| Normal | [ ] | [ ] | [ ] | [ ] | [ ] |
| Disconnect mid-request | [ ] | [ ] | [ ] | [ ] | [ ] |
| Klik 2x setelah completed | [ ] | [ ] | [ ] | [ ] | N/A |
| Timeout client backend selesai | [ ] | [ ] | [ ] | [ ] | [ ] |
| Validasi bisnis | [ ] | [ ] | [ ] | [ ] | [ ] |
| Socket dimatikan | [ ] | [ ] | [ ] | [ ] | N/A |
| Replay idempotency | N/A | N/A | N/A | [ ] | [ ] |

Tandai centang setelah eksekusi.
